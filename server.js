const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");
const fs = require("fs");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const MAIN_ROOM = "global";
const ADMIN_USERNAME = "akaza";
const ADMIN_KEY = process.env.ADMIN_KEY || "akaza_secret_2026";
const HISTORY_FILE = path.join(__dirname, "messages.json");

app.use(express.static(__dirname));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// Încarcă mesajele salvate permanent din messages.json
function loadHistory() {
  try {
    if (fs.existsSync(HISTORY_FILE)) {
      const raw = fs.readFileSync(HISTORY_FILE, "utf8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    console.error("Eroare la citirea istoricului:", err);
  }
  return [];
}

let messageHistory = loadHistory();

function saveMessage(msgObj) {
  messageHistory.push(msgObj);
  try {
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(messageHistory, null, 2), "utf8");
  } catch (err) {
    console.error("Eroare la salvarea mesajului:", err);
  }
}

// deviceId -> { username, isAdmin, mutedUntil }
const deviceProfiles = new Map();
// socket.id -> deviceId
const socketToDevice = new Map();
// Referință către loop-ul de spam activ al adminului
let activeSpamTimer = null;

function stopSpamLoop() {
  if (activeSpamTimer) {
    clearInterval(activeSpamTimer);
    activeSpamTimer = null;
  }
}

function getOnlineList() {
  const users = [];
  const seenDevices = new Set();

  for (const [, devId] of socketToDevice.entries()) {
    if (seenDevices.has(devId)) continue;
    const profile = deviceProfiles.get(devId);
    if (profile) {
      seenDevices.add(devId);
      const isMuted = profile.mutedUntil && profile.mutedUntil > Date.now();
      users.push({
        username: profile.username,
        isAdmin: profile.isAdmin,
        muted: Boolean(isMuted)
      });
    }
  }
  return users;
}

function broadcastOnlineUsers() {
  io.to(MAIN_ROOM).emit("room users", getOnlineList());
}

function findDeviceByUsername(targetName) {
  const lower = (targetName || "").trim().toLowerCase();
  for (const [devId, profile] of deviceProfiles.entries()) {
    if (profile.username.toLowerCase() === lower) {
      return { devId, profile };
    }
  }
  return null;
}

function getActiveSocketsForDevice(devId) {
  const sockets = [];
  for (const [sockId, mappedDevId] of socketToDevice.entries()) {
    if (mappedDevId === devId) {
      sockets.push(sockId);
    }
  }
  return sockets;
}

io.on("connection", (socket) => {
  socket.on("auth device", ({ deviceId, rawUsername, adminKey }, callback) => {
    const cleanDeviceId = (deviceId || "").trim();
    if (!cleanDeviceId || cleanDeviceId.length < 8) {
      return callback?.({ ok: false, error: "Device ID invalid." });
    }

    const existingProfile = deviceProfiles.get(cleanDeviceId);

    if (existingProfile) {
      socketToDevice.set(socket.id, cleanDeviceId);
      socket.join(MAIN_ROOM);
      broadcastOnlineUsers();

      return callback?.({
        ok: true,
        username: existingProfile.username,
        isAdmin: existingProfile.isAdmin,
        mutedUntil: existingProfile.mutedUntil || 0,
        history: messageHistory
      });
    }

    const cleanName = (rawUsername || "").trim();
    if (cleanName.length < 2 || cleanName.length > 20) {
      return callback?.({ ok: false, error: "Username-ul trebuie să aibă între 2 și 20 de caractere." });
    }

    const wantsAdminName = cleanName.toLowerCase() === ADMIN_USERNAME;
    if (wantsAdminName && (adminKey || "").trim() !== ADMIN_KEY) {
      return callback?.({
        ok: false,
        error: "Numele 'akaza' este rezervat exclusiv adminului."
      });
    }

    for (const [otherDevId, profile] of deviceProfiles.entries()) {
      if (otherDevId !== cleanDeviceId && profile.username.toLowerCase() === cleanName.toLowerCase()) {
        return callback?.({
          ok: false,
          error: "Acest username este deja folosit de alt device."
        });
      }
    }

    const finalUsername = wantsAdminName ? ADMIN_USERNAME : cleanName;
    const isAdmin = wantsAdminName;

    const newProfile = {
      username: finalUsername,
      isAdmin,
      mutedUntil: 0
    };

    deviceProfiles.set(cleanDeviceId, newProfile);
    socketToDevice.set(socket.id, cleanDeviceId);
    socket.join(MAIN_ROOM);

    broadcastOnlineUsers();

    const joinMsg = {
      user: "Sistem",
      text: `${finalUsername} a intrat pe chat.`,
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      system: true
    };
    saveMessage(joinMsg);
    io.to(MAIN_ROOM).emit("chat message", joinMsg);

    callback?.({
      ok: true,
      username: finalUsername,
      isAdmin,
      mutedUntil: 0,
      history: messageHistory
    });
  });

  socket.on("chat message", (rawText) => {
    const devId = socketToDevice.get(socket.id);
    const profile = devId ? deviceProfiles.get(devId) : null;
    if (!profile) return;

    const text = (rawText || "").trim();
    if (!text) return;

    if (!profile.isAdmin && profile.mutedUntil && profile.mutedUntil > Date.now()) {
      const remainingSec = Math.ceil((profile.mutedUntil - Date.now()) / 1000);
      socket.emit("chat message", {
        user: "Sistem",
        text: `Ai mute! Mai ai ${remainingSec}s până poți scrie din nou.`,
        time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        system: true
      });
      return;
    }

    if (text.startsWith("/")) {
      if (!profile.isAdmin) {
        socket.emit("chat message", {
          user: "Sistem",
          text: "Doar adminul (akaza) poate folosi comenzi.",
          time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          system: true
        });
        return;
      }

      const parts = text.split(/\s+/);
      const cmd = parts[0].toLowerCase();

      if (cmd === "/mute") {
        const targetName = parts[1];
        const seconds = parseInt(parts[2], 10);
        if (!targetName || isNaN(seconds) || seconds <= 0) {
          socket.emit("chat message", {
            user: "Sistem",
            text: "Folosire: /mute nume secunde",
            time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            system: true
          });
          return;
        }

        const found = findDeviceByUsername(targetName);
        if (!found || found.profile.isAdmin) {
          socket.emit("chat message", {
            user: "Sistem",
            text: "Utilizator negăsit sau nu poate fi moderat.",
            time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            system: true
          });
          return;
        }

        found.profile.mutedUntil = Date.now() + seconds * 1000;
        deviceProfiles.set(found.devId, found.profile);
        broadcastOnlineUsers();

        const muteMsg = {
          user: "Sistem",
          text: `${found.profile.username} a primit mute ${seconds}s de la akaza.`,
          time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          system: true
        };
        saveMessage(muteMsg);
        io.to(MAIN_ROOM).emit("chat message", muteMsg);
        return;
      }

      if (cmd === "/unmute") {
        const targetName = parts[1];
        const found = findDeviceByUsername(targetName);
        if (!found) {
          socket.emit("chat message", {
            user: "Sistem",
            text: "Utilizator negăsit.",
            time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            system: true
          });
          return;
        }

        found.profile.mutedUntil = 0;
        deviceProfiles.set(found.devId, found.profile);
        broadcastOnlineUsers();

        const unmuteMsg = {
          user: "Sistem",
          text: `${found.profile.username} a primit unmute de la akaza.`,
          time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          system: true
        };
        saveMessage(unmuteMsg);
        io.to(MAIN_ROOM).emit("chat message", unmuteMsg);
        return;
      }

      if (cmd === "/kick") {
        const targetName = parts[1];
        const found = findDeviceByUsername(targetName);
        if (!found || found.profile.isAdmin) {
          socket.emit("chat message", {
            user: "Sistem",
            text: "Utilizator negăsit sau nu poate fi scos.",
            time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            system: true
          });
          return;
        }

        const targetSockets = getActiveSocketsForDevice(found.devId);
        deviceProfiles.delete(found.devId);

        for (const sId of targetSockets) {
          socketToDevice.delete(sId);
          const sObj = io.sockets.sockets.get(sId);
          if (sObj) {
            sObj.emit("kicked", "Ai fost scos de pe chat de către admin (akaza).");
            sObj.disconnect(true);
          }
        }

        broadcastOnlineUsers();

        const kickMsg = {
          user: "Sistem",
          text: `${found.profile.username} a fost scos de pe chat de către akaza.`,
          time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          system: true
        };
        saveMessage(kickMsg);
        io.to(MAIN_ROOM).emit("chat message", kickMsg);
        return;
      }

      // /spam <delay_ms> <mesaj...>
      if (cmd === "/spam") {
        const delayMs = parseInt(parts[1], 10);
        const spamText = text.replace(/^\/spam\s+\d+\s*/i, "").trim();

        if (isNaN(delayMs) || delayMs < 100 || delayMs > 60000 || !spamText) {
          socket.emit("chat message", {
            user: "Sistem",
            text: "Folosire: /spam delay_ms mesaj (ex: /spam 500 salut, minim 100ms). Folosește /stopspam pentru oprire.",
            time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            system: true
          });
          return;
        }

        stopSpamLoop();

        const emitSpamOnce = () => {
          const spamMsg = {
            user: profile.username,
            text: spamText,
            time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            system: false,
            isAdmin: true
          };
          saveMessage(spamMsg);
          io.to(MAIN_ROOM).emit("chat message", spamMsg);
        };

        emitSpamOnce();
        activeSpamTimer = setInterval(emitSpamOnce, delayMs);
        return;
      }

      if (cmd === "/stopspam") {
        stopSpamLoop();
        socket.emit("chat message", {
          user: "Sistem",
          text: "Spam-ul a fost oprit.",
          time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          system: true
        });
        return;
      }

      socket.emit("chat message", {
        user: "Sistem",
        text: "Comenzi: /spam delay_ms mesaj | /stopspam | /mute user sec | /unmute user | /kick user",
        time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        system: true
      });
      return;
    }

    const chatMsg = {
      user: profile.username,
      text,
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      system: false,
      isAdmin: profile.isAdmin
    };
    saveMessage(chatMsg);
    io.to(MAIN_ROOM).emit("chat message", chatMsg);
  });

  socket.on("disconnect", () => {
    const devId = socketToDevice.get(socket.id);
    if (!devId) return;

    socketToDevice.delete(socket.id);
    broadcastOnlineUsers();
  });
});

server.listen(PORT, () => {
  console.log(`Server pornit pe portul ${PORT}`);
});

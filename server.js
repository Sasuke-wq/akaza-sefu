const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const ADMIN_USERNAME = "akaza";
const ADMIN_KEY = process.env.ADMIN_KEY || "akaza_secret_2026";

app.use(express.static(__dirname));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// deviceId -> { username, room, isAdmin, mutedUntil }
const deviceProfiles = new Map();
// socket.id -> deviceId
const socketToDevice = new Map();

function getOnlineList(room) {
  const users = [];
  const seenDevices = new Set();

  for (const [sockId, devId] of socketToDevice.entries()) {
    if (seenDevices.has(devId)) continue;
    const profile = deviceProfiles.get(devId);
    if (profile && profile.room === room) {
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

function broadcastRoomUsers(room) {
  io.to(room).emit("room users", getOnlineList(room));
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
  // Autentificare / reconectare permanentă pe baza deviceId
  socket.on("auth device", ({ deviceId, rawUsername, adminKey, room }, callback) => {
    const cleanDeviceId = (deviceId || "").trim();
    if (!cleanDeviceId || cleanDeviceId.length < 8) {
      return callback?.({ ok: false, error: "Device ID invalid." });
    }

    const existingProfile = deviceProfiles.get(cleanDeviceId);

    // Dacă acest device este deja înregistrat permanent, îi păstrează identitatea
    if (existingProfile) {
      const targetRoom = room || existingProfile.room || "general";
      if (existingProfile.room && existingProfile.room !== targetRoom) {
        socket.leave(existingProfile.room);
      }
      existingProfile.room = targetRoom;
      deviceProfiles.set(cleanDeviceId, existingProfile);
      socketToDevice.set(socket.id, cleanDeviceId);
      socket.join(targetRoom);

      broadcastRoomUsers(targetRoom);

      return callback?.({
        ok: true,
        username: existingProfile.username,
        room: targetRoom,
        isAdmin: existingProfile.isAdmin,
        mutedUntil: existingProfile.mutedUntil || 0
      });
    }

    // Device nou: validăm username-ul ales
    const cleanName = (rawUsername || "").trim();
    if (cleanName.length < 2 || cleanName.length > 20) {
      return callback?.({ ok: false, error: "Username-ul trebuie să aibă între 2 și 20 de caractere." });
    }

    // Blocăm strict numele "akaza" pentru oricine nu are cheia de admin corectă
    const wantsAdminName = cleanName.toLowerCase() === ADMIN_USERNAME;
    if (wantsAdminName) {
      if ((adminKey || "").trim() !== ADMIN_KEY) {
        return callback?.({
          ok: false,
          error: "Numele 'akaza' este rezervat exclusiv adminului."
        });
      }
    }

    // Verificăm dacă numele este deja legat de alt device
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
    const targetRoom = room || "general";

    const newProfile = {
      username: finalUsername,
      room: targetRoom,
      isAdmin,
      mutedUntil: 0
    };

    deviceProfiles.set(cleanDeviceId, newProfile);
    socketToDevice.set(socket.id, cleanDeviceId);
    socket.join(targetRoom);

    broadcastRoomUsers(targetRoom);

    io.to(targetRoom).emit("chat message", {
      user: "Sistem",
      text: `${finalUsername} s-a conectat pe #${targetRoom}.`,
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      system: true
    });

    callback?.({
      ok: true,
      username: finalUsername,
      room: targetRoom,
      isAdmin,
      mutedUntil: 0
    });
  });

  socket.on("switch room", (newRoom) => {
    const devId = socketToDevice.get(socket.id);
    const profile = devId ? deviceProfiles.get(devId) : null;
    if (!profile) return;

    const oldRoom = profile.room;
    if (oldRoom === newRoom) return;

    socket.leave(oldRoom);
    socket.join(newRoom);
    profile.room = newRoom;
    deviceProfiles.set(devId, profile);

    broadcastRoomUsers(oldRoom);
    broadcastRoomUsers(newRoom);
  });

  socket.on("chat message", (rawText) => {
    const devId = socketToDevice.get(socket.id);
    const profile = devId ? deviceProfiles.get(devId) : null;
    if (!profile) return;

    const text = (rawText || "").trim();
    if (!text) return;

    // Verificare mute (adminul nu are mute)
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

    // Procesare comenzi doar dacă expeditorul este admin ("akaza")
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

      // /mute <username> <secunde>
      if (cmd === "/mute") {
        const targetName = parts[1];
        const seconds = parseInt(parts[2], 10);
        if (!targetName || isNaN(seconds) || seconds <= 0) {
          socket.emit("chat message", {
            user: "Sistem",
            text: "Folosire: /mute nume secunde (ex: /mute ionut 30)",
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
        broadcastRoomUsers(found.profile.room);

        io.to(profile.room).emit("chat message", {
          user: "Sistem",
          text: `${found.profile.username} a primit mute ${seconds}s de la akaza.`,
          time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          system: true
        });
        return;
      }

      // /unmute <username>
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
        broadcastRoomUsers(found.profile.room);

        io.to(profile.room).emit("chat message", {
          user: "Sistem",
          text: `${found.profile.username} a primit unmute de la akaza.`,
          time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          system: true
        });
        return;
      }

      // /kick <username>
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

        const targetRoom = found.profile.room;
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

        broadcastRoomUsers(targetRoom);
        io.to(profile.room).emit("chat message", {
          user: "Sistem",
          text: `${found.profile.username} a fost scos de pe site de către akaza.`,
          time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          system: true
        });
        return;
      }

      // /spam <numar> <mesaj...>
      if (cmd === "/spam") {
        const count = parseInt(parts[1], 10);
        const spamText = text.replace(/^\/spam\s+\d+\s*/i, "").trim();
        if (isNaN(count) || count < 1 || count > 30 || !spamText) {
          socket.emit("chat message", {
            user: "Sistem",
            text: "Folosire: /spam 10 mesajul tau (maxim 30 mesaje odată).",
            time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            system: true
          });
          return;
        }

        let sent = 0;
        const interval = setInterval(() => {
          sent++;
          io.to(profile.room).emit("chat message", {
            user: profile.username,
            text: spamText,
            time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            system: false,
            isAdmin: true
          });
          if (sent >= count) {
            clearInterval(interval);
          }
        }, 70);
        return;
      }

      socket.emit("chat message", {
        user: "Sistem",
        text: "Comenzi admin: /mute nume secunde | /unmute nume | /kick nume | /spam numar mesaj",
        time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        system: true
      });
      return;
    }

    // Mesaj normal
    io.to(profile.room).emit("chat message", {
      user: profile.username,
      text,
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      system: false,
      isAdmin: profile.isAdmin
    });
  });

  socket.on("disconnect", () => {
    const devId = socketToDevice.get(socket.id);
    if (!devId) return;

    socketToDevice.delete(socket.id);
    const profile = deviceProfiles.get(devId);
    if (profile) {
      broadcastRoomUsers(profile.room);
    }
  });
});

server.listen(PORT, () => {
  console.log(`Server pornit pe portul ${PORT}`);
});

const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");
const fs = require("fs");
const fsp = require("fs/promises");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 3e6
});

const PORT = process.env.PORT || 3000;
const MAIN_ROOM = "global";
const ADMIN_USERNAME = "akaza";
const ADMIN_KEY = process.env.ADMIN_KEY || "akaza_secret_2026";

const USERS_FILE = path.join(__dirname, "users.json");
const MESSAGES_FILE = path.join(__dirname, "messages.json");

app.use(express.static(__dirname));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

function readJsonArraySync(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    console.error("Eroare la citirea fișierului:", filePath, err);
  }
  return [];
}

// Scriere asincronă coadată ca să nu blocheze event loop-ul la spam
const writeQueues = new Map();
function queueJsonWrite(filePath, data) {
  const snapshot = JSON.stringify(data, null, 2);
  const prev = writeQueues.get(filePath) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(() => fsp.writeFile(filePath, snapshot, "utf8"))
    .catch((err) => console.error("Eroare la scrierea fișierului:", filePath, err));
  writeQueues.set(filePath, next);
  return next;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(":")) return false;
  const [salt, originalHex] = storedHash.split(":");
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  const originalBuf = Buffer.from(originalHex, "hex");
  if (derivedBuf.length !== originalBuf.length) return false;
  return crypto.timingSafeEqual(derivedBuf, originalBuf);
}

let usersDb = readJsonArraySync(USERS_FILE);
let messageHistory = readJsonArraySync(MESSAGES_FILE).slice(-150);

function ensureAdminAccount() {
  const exists = usersDb.find((u) => u.username.toLowerCase() === ADMIN_USERNAME);
  if (!exists) {
    usersDb.push({
      username: ADMIN_USERNAME,
      passwordHash: hashPassword(ADMIN_KEY),
      isAdmin: true,
      displayName: "Akaza",
      bio: "Admin principal",
      avatar: "",
      accentColor: "#faa61a"
    });
    queueJsonWrite(USERS_FILE, usersDb);
  } else if (!exists.isAdmin) {
    exists.isAdmin = true;
    queueJsonWrite(USERS_FILE, usersDb);
  }
}
ensureAdminAccount();

function sanitizePublicUser(u, onlineSet, mutedMap) {
  const mutedUntil = mutedMap.get(u.username.toLowerCase()) || 0;
  return {
    username: u.username,
    displayName: u.displayName || u.username,
    bio: u.bio || "",
    avatar: u.avatar || "",
    accentColor: u.accentColor || (u.isAdmin ? "#faa61a" : "#5865f2"),
    isAdmin: Boolean(u.isAdmin),
    online: onlineSet.has(u.username.toLowerCase()),
    muted: Boolean(!u.isAdmin && mutedUntil > Date.now())
  };
}

function saveMessage(msgObj) {
  messageHistory.push(msgObj);
  if (messageHistory.length > 150) {
    messageHistory = messageHistory.slice(-150);
  }
  queueJsonWrite(MESSAGES_FILE, messageHistory);
}

const socketToUser = new Map();
const mutedUntilMap = new Map();

let activeSpamTimer = null;
let activeSpamInfo = null;

function stopSpamLoop() {
  if (activeSpamTimer) {
    clearInterval(activeSpamTimer);
    activeSpamTimer = null;
  }
  const prev = activeSpamInfo;
  activeSpamInfo = null;
  return prev;
}

function getOnlineUsernamesLower() {
  const set = new Set();
  for (const uname of socketToUser.values()) {
    set.add(uname.toLowerCase());
  }
  return set;
}

function broadcastUsersState() {
  const onlineSet = getOnlineUsernamesLower();
  const payload = usersDb.map((u) => sanitizePublicUser(u, onlineSet, mutedUntilMap));
  io.to(MAIN_ROOM).emit("users update", payload);
}

function getSocketsByUsername(targetLower) {
  const list = [];
  for (const [sockId, uname] of socketToUser.entries()) {
    if (uname.toLowerCase() === targetLower) {
      list.push(sockId);
    }
  }
  return list;
}

io.on("connection", (socket) => {
  socket.on("register account", ({ username, password, adminKey }, callback) => {
    const cleanUser = (username || "").trim();
    const cleanPass = password || "";
    const cleanAdminKey = (adminKey || "").trim();

    if (!/^[a-zA-Z0-9_.-]{2,20}$/.test(cleanUser)) {
      return callback?.({
        ok: false,
        error: "Username-ul trebuie să aibă 2-20 caractere (litere, cifre, _, ., -)."
      });
    }
    if (cleanPass.length < 4) {
      return callback?.({
        ok: false,
        error: "Parola trebuie să aibă cel puțin 4 caractere."
      });
    }

    const lower = cleanUser.toLowerCase();
    if (lower === ADMIN_USERNAME) {
      if (cleanAdminKey !== ADMIN_KEY) {
        return callback?.({
          ok: false,
          error: "Contul 'akaza' necesită cheia validă de admin."
        });
      }
      const existingAdmin = usersDb.find((u) => u.username.toLowerCase() === ADMIN_USERNAME);
      if (existingAdmin) {
        return callback?.({
          ok: false,
          error: "Contul 'akaza' există deja. Folosește tab-ul Autentificare."
        });
      }
    }

    if (usersDb.some((u) => u.username.toLowerCase() === lower)) {
      return callback?.({
        ok: false,
        error: "Acest username este deja înregistrat."
      });
    }

    const isAdmin = lower === ADMIN_USERNAME;
    const newUser = {
      username: isAdmin ? ADMIN_USERNAME : cleanUser,
      passwordHash: hashPassword(cleanPass),
      isAdmin,
      displayName: isAdmin ? "Akaza" : cleanUser,
      bio: isAdmin ? "Admin principal" : "Membru nou",
      avatar: "",
      accentColor: isAdmin ? "#faa61a" : "#5865f2"
    };

    usersDb.push(newUser);
    queueJsonWrite(USERS_FILE, usersDb);

    socketToUser.set(socket.id, newUser.username);
    socket.join(MAIN_ROOM);
    broadcastUsersState();

    const joinMsg = {
      id: crypto.randomUUID(),
      user: newUser.username,
      displayName: newUser.displayName,
      avatar: newUser.avatar,
      accentColor: newUser.accentColor,
      isAdmin: newUser.isAdmin,
      text: "s-a alăturat conversației.",
      image: "",
      mentions: [],
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      system: true
    };
    saveMessage(joinMsg);
    io.to(MAIN_ROOM).emit("chat message", joinMsg);

    const onlineSet = getOnlineUsernamesLower();
    callback?.({
      ok: true,
      profile: sanitizePublicUser(newUser, onlineSet, mutedUntilMap),
      history: messageHistory
    });
  });

  socket.on("login account", ({ username, password, adminKey }, callback) => {
    const cleanUser = (username || "").trim();
    const cleanPass = password || "";
    const cleanAdminKey = (adminKey || "").trim();
    const lower = cleanUser.toLowerCase();

    if (lower === ADMIN_USERNAME && cleanAdminKey === ADMIN_KEY) {
      let adminUser = usersDb.find((u) => u.username.toLowerCase() === ADMIN_USERNAME);
      if (!adminUser) {
        adminUser = {
          username: ADMIN_USERNAME,
          passwordHash: hashPassword(cleanPass || ADMIN_KEY),
          isAdmin: true,
          displayName: "Akaza",
          bio: "Admin principal",
          avatar: "",
          accentColor: "#faa61a"
        };
        usersDb.push(adminUser);
        queueJsonWrite(USERS_FILE, usersDb);
      } else if (!adminUser.isAdmin) {
        adminUser.isAdmin = true;
        queueJsonWrite(USERS_FILE, usersDb);
      }

      socketToUser.set(socket.id, adminUser.username);
      socket.join(MAIN_ROOM);
      broadcastUsersState();

      const onlineSet = getOnlineUsernamesLower();
      return callback?.({
        ok: true,
        profile: sanitizePublicUser(adminUser, onlineSet, mutedUntilMap),
        history: messageHistory
      });
    }

    const found = usersDb.find((u) => u.username.toLowerCase() === lower);
    if (!found) {
      return callback?.({ ok: false, error: "Contul nu există. Creează unul nou." });
    }

    if (!verifyPassword(cleanPass, found.passwordHash)) {
      return callback?.({ ok: false, error: "Parolă incorectă." });
    }

    socketToUser.set(socket.id, found.username);
    socket.join(MAIN_ROOM);
    broadcastUsersState();

    const onlineSet = getOnlineUsernamesLower();
    callback?.({
      ok: true,
      profile: sanitizePublicUser(found, onlineSet, mutedUntilMap),
      history: messageHistory
    });
  });

  socket.on("update profile", ({ displayName, bio, avatar, accentColor }, callback) => {
    const currentUsername = socketToUser.get(socket.id);
    if (!currentUsername) return callback?.({ ok: false, error: "Neautentificat." });

    const userObj = usersDb.find((u) => u.username.toLowerCase() === currentUsername.toLowerCase());
    if (!userObj) return callback?.({ ok: false, error: "Utilizator negăsit." });

    const cleanDisplay = (displayName || "").trim().slice(0, 24) || userObj.username;
    const cleanBio = (bio || "").trim().slice(0, 120);
    const cleanAccent = /^#[0-9a-fA-F]{6}$/.test((accentColor || "").trim())
      ? accentColor.trim()
      : userObj.accentColor || "#5865f2";

    let cleanAvatar = userObj.avatar || "";
    if (typeof avatar === "string") {
      const trimmedAv = avatar.trim();
      if (trimmedAv === "") {
        cleanAvatar = "";
      } else if (trimmedAv.startsWith("data:image/") && trimmedAv.length < 1_200_000) {
        cleanAvatar = trimmedAv;
      } else if (/^https?:\/\/.+/i.test(trimmedAv) && trimmedAv.length < 500) {
        cleanAvatar = trimmedAv;
      }
    }

    userObj.displayName = cleanDisplay;
    userObj.bio = cleanBio;
    userObj.avatar = cleanAvatar;
    userObj.accentColor = cleanAccent;
    queueJsonWrite(USERS_FILE, usersDb);

    broadcastUsersState();

    const onlineSet = getOnlineUsernamesLower();
    callback?.({
      ok: true,
      profile: sanitizePublicUser(userObj, onlineSet, mutedUntilMap)
    });
  });

  socket.on("chat message", ({ text, image }, callback) => {
    const currentUsername = socketToUser.get(socket.id);
    if (!currentUsername) return;

    const userObj = usersDb.find((u) => u.username.toLowerCase() === currentUsername.toLowerCase());
    if (!userObj) return;

    const cleanText = (text || "").trim();
    let cleanImage = "";
    if (typeof image === "string" && image.trim()) {
      const imgTrim = image.trim();
      if (imgTrim.startsWith("data:image/") && imgTrim.length < 2_500_000) {
        cleanImage = imgTrim;
      } else if (/^https?:\/\/.+/i.test(imgTrim) && imgTrim.length < 600) {
        cleanImage = imgTrim;
      }
    }

    if (!cleanText && !cleanImage) return;

    const muteExpiry = mutedUntilMap.get(userObj.username.toLowerCase()) || 0;
    if (!userObj.isAdmin && muteExpiry > Date.now()) {
      const remSec = Math.ceil((muteExpiry - Date.now()) / 1000);
      socket.emit("chat message", {
        id: crypto.randomUUID(),
        user: "Sistem",
        displayName: "Sistem",
        text: `Ai mute! Mai ai ${remSec}s până poți trimite mesaje.`,
        image: "",
        mentions: [],
        time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        system: true
      });
      return;
    }

    if (cleanText.startsWith("/") && !cleanImage) {
      if (!userObj.isAdmin) {
        socket.emit("chat message", {
          id: crypto.randomUUID(),
          user: "Sistem",
          displayName: "Sistem",
          text: "Doar adminul (akaza) poate folosi comenzi.",
          image: "",
          mentions: [],
          time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          system: true
        });
        return;
      }

      const parts = cleanText.split(/\s+/);
      const cmd = parts[0].toLowerCase();

      if (cmd === "/mute") {
        const target = (parts[1] || "").trim().toLowerCase();
        const seconds = parseInt(parts[2], 10);
        const targetUser = usersDb.find((u) => u.username.toLowerCase() === target);

        if (!targetUser || targetUser.isAdmin || isNaN(seconds) || seconds <= 0) {
          socket.emit("chat message", {
            id: crypto.randomUUID(),
            user: "Sistem",
            displayName: "Sistem",
            text: "Folosire: /mute username secunde",
            image: "",
            mentions: [],
            time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            system: true
          });
          return;
        }

        mutedUntilMap.set(targetUser.username.toLowerCase(), Date.now() + seconds * 1000);
        broadcastUsersState();

        const sysMsg = {
          id: crypto.randomUUID(),
          user: "Sistem",
          displayName: "Sistem",
          text: `${targetUser.displayName || targetUser.username} a primit mute ${seconds}s.`,
          image: "",
          mentions: [],
          time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          system: true
        };
        saveMessage(sysMsg);
        io.to(MAIN_ROOM).emit("chat message", sysMsg);
        return;
      }

      if (cmd === "/unmute") {
        const target = (parts[1] || "").trim().toLowerCase();
        const targetUser = usersDb.find((u) => u.username.toLowerCase() === target);
        if (!targetUser) {
          socket.emit("chat message", {
            id: crypto.randomUUID(),
            user: "Sistem",
            displayName: "Sistem",
            text: "Utilizator negăsit.",
            image: "",
            mentions: [],
            time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            system: true
          });
          return;
        }

        mutedUntilMap.delete(targetUser.username.toLowerCase());
        broadcastUsersState();

        const sysMsg = {
          id: crypto.randomUUID(),
          user: "Sistem",
          displayName: "Sistem",
          text: `${targetUser.displayName || targetUser.username} a primit unmute.`,
          image: "",
          mentions: [],
          time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          system: true
        };
        saveMessage(sysMsg);
        io.to(MAIN_ROOM).emit("chat message", sysMsg);
        return;
      }

      if (cmd === "/kick") {
        const target = (parts[1] || "").trim().toLowerCase();
        const targetUser = usersDb.find((u) => u.username.toLowerCase() === target);
        if (!targetUser || targetUser.isAdmin) {
          socket.emit("chat message", {
            id: crypto.randomUUID(),
            user: "Sistem",
            displayName: "Sistem",
            text: "Utilizator negăsit sau nu poate fi scos.",
            image: "",
            mentions: [],
            time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            system: true
          });
          return;
        }

        const sockIds = getSocketsByUsername(targetUser.username.toLowerCase());
        for (const sId of sockIds) {
          socketToUser.delete(sId);
          const sObj = io.sockets.sockets.get(sId);
          if (sObj) {
            sObj.emit("kicked", "Ai fost scos din conversație de către admin (akaza).");
            sObj.disconnect(true);
          }
        }
        broadcastUsersState();

        const sysMsg = {
          id: crypto.randomUUID(),
          user: "Sistem",
          displayName: "Sistem",
          text: `${targetUser.displayName || targetUser.username} a fost scos de pe chat.`,
          image: "",
          mentions: [],
          time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          system: true
        };
        saveMessage(sysMsg);
        io.to(MAIN_ROOM).emit("chat message", sysMsg);
        return;
      }

      if (cmd === "/spam") {
        const delayMs = parseInt(parts[1], 10);
        const spamText = cleanText.replace(/^\/spam\s+\d+\s*/i, "").trim();
        if (isNaN(delayMs) || delayMs < 250 || delayMs > 60000 || !spamText) {
          socket.emit("chat message", {
            id: crypto.randomUUID(),
            user: "Sistem",
            displayName: "Sistem",
            text: "Folosire: /spam delay_ms mesaj (minim 250ms) | Oprire: /stopspam",
            image: "",
            mentions: [],
            time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            system: true
          });
          return;
        }

        stopSpamLoop();
        activeSpamInfo = { delayMs, text: spamText };

        socket.emit("chat message", {
          id: crypto.randomUUID(),
          user: "Sistem",
          displayName: "Sistem",
          text: `Spam pornit la fiecare ${delayMs}ms. Scrie /stopspam pentru a opri.`,
          image: "",
          mentions: [],
          time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          system: true
        });

        const sendOnce = () => {
          const spamMsg = {
            id: crypto.randomUUID(),
            user: userObj.username,
            displayName: userObj.displayName || userObj.username,
            avatar: userObj.avatar || "",
            accentColor: userObj.accentColor || "#faa61a",
            isAdmin: true,
            text: spamText,
            image: "",
            mentions: [],
            time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            system: false
          };
          saveMessage(spamMsg);
          io.to(MAIN_ROOM).emit("chat message", spamMsg);
        };

        sendOnce();
        activeSpamTimer = setInterval(sendOnce, delayMs);
        return;
      }

      if (cmd === "/stopspam") {
        const prev = stopSpamLoop();
        socket.emit("chat message", {
          id: crypto.randomUUID(),
          user: "Sistem",
          displayName: "Sistem",
          text: prev ? `Spam-ul ("${prev.text}") a fost oprit.` : "Nu rulează niciun spam.",
          image: "",
          mentions: [],
          time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          system: true
        });
        return;
      }
    }

    const mentionMatches = [...cleanText.matchAll(/@([a-zA-Z0-9_.-]{2,20})/g)];
    const mentions = [];
    for (const m of mentionMatches) {
      const candidate = m[1].toLowerCase();
      const matchedUser = usersDb.find((u) => u.username.toLowerCase() === candidate);
      if (matchedUser && !mentions.includes(matchedUser.username)) {
        mentions.push(matchedUser.username);
      }
    }

    const msgObj = {
      id: crypto.randomUUID(),
      user: userObj.username,
      displayName: userObj.displayName || userObj.username,
      avatar: userObj.avatar || "",
      accentColor: userObj.accentColor || "#5865f2",
      isAdmin: Boolean(userObj.isAdmin),
      text: cleanText,
      image: cleanImage,
      mentions,
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      system: false
    };

    saveMessage(msgObj);
    io.to(MAIN_ROOM).emit("chat message", msgObj);
    callback?.({ ok: true });
  });

  socket.on("disconnect", () => {
    const uname = socketToUser.get(socket.id);
    if (!uname) return;
    socketToUser.delete(socket.id);
    broadcastUsersState();
  });
});

server.listen(PORT, () => {
  console.log(`Server pornit pe portul ${PORT}`);
});

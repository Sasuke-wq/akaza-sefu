const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;

app.use(express.static(__dirname));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// Fiecare conexiune (socket.id) are propriul user și propriul canal curent
const connectedUsers = new Map(); // socket.id -> { username, room }

function getOnlineList(room) {
  const users = [];
  for (const data of connectedUsers.values()) {
    if (data.room === room) {
      users.push(data.username);
    }
  }
  return users;
}

function broadcastRoomUsers(room) {
  io.to(room).emit("room users", getOnlineList(room));
}

io.on("connection", (socket) => {
  // Pasul 1: Device-ul se conectează și își setează username-ul
  socket.on("register user", ({ rawUsername, room }, callback) => {
    const cleanName = (rawUsername || "").trim();

    if (cleanName.length < 2 || cleanName.length > 20) {
      return callback?.({ ok: false, error: "Username-ul trebuie să aibă între 2 și 20 de caractere." });
    }

    // Verifică dacă numele e deja folosit de o altă conexiune activă
    for (const [id, data] of connectedUsers.entries()) {
      if (id !== socket.id && data.username.toLowerCase() === cleanName.toLowerCase()) {
        return callback?.({ ok: false, error: "Acest username este deja online. Alege altul." });
      }
    }

    const targetRoom = room || "general";
    const previous = connectedUsers.get(socket.id);

    if (previous?.room) {
      socket.leave(previous.room);
    }

    socket.join(targetRoom);
    connectedUsers.set(socket.id, { username: cleanName, room: targetRoom });

    if (previous?.room && previous.room !== targetRoom) {
      broadcastRoomUsers(previous.room);
    }

    broadcastRoomUsers(targetRoom);

    io.to(targetRoom).emit("chat message", {
      user: "Sistem",
      text: `${cleanName} s-a conectat pe #${targetRoom}.`,
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      system: true
    });

    callback?.({ ok: true, username: cleanName, room: targetRoom });
  });

  // Schimbare canal pentru conexiunea curentă
  socket.on("switch room", (newRoom) => {
    const current = connectedUsers.get(socket.id);
    if (!current) return;

    const oldRoom = current.room;
    if (oldRoom === newRoom) return;

    socket.leave(oldRoom);
    socket.join(newRoom);
    current.room = newRoom;
    connectedUsers.set(socket.id, current);

    broadcastRoomUsers(oldRoom);
    broadcastRoomUsers(newRoom);

    io.to(oldRoom).emit("chat message", {
      user: "Sistem",
      text: `${current.username} a ieșit de pe #${oldRoom}.`,
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      system: true
    });

    io.to(newRoom).emit("chat message", {
      user: "Sistem",
      text: `${current.username} a intrat pe #${newRoom}.`,
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      system: true
    });
  });

  // Trimitere mesaj doar dacă device-ul are username înregistrat pe această conexiune
  socket.on("chat message", (rawText) => {
    const current = connectedUsers.get(socket.id);
    if (!current) return;

    const text = (rawText || "").trim();
    if (!text) return;

    io.to(current.room).emit("chat message", {
      user: current.username,
      text,
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      system: false
    });
  });

  // Deconectare (închidere tab / pierdere semnal / refresh)
  socket.on("disconnect", () => {
    const current = connectedUsers.get(socket.id);
    if (!current) return;

    connectedUsers.delete(socket.id);
    broadcastRoomUsers(current.room);

    io.to(current.room).emit("chat message", {
      user: "Sistem",
      text: `${current.username} s-a deconectat.`,
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      system: true
    });
  });
});

server.listen(PORT, () => {
  console.log(`Server pornit pe portul ${PORT}`);
});

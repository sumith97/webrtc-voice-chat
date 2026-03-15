const https = require('https');
const express = require('express');
const { Server } = require('socket.io');
const selfsigned = require('selfsigned');
const os = require('os');
const path = require('path');

// ─── Generate self-signed TLS cert (lets mobile browsers use mic) ───────────
const attrs = [{ name: 'commonName', value: 'lan-voice' }];
const pems = selfsigned.generate(attrs, { days: 365, keySize: 2048 });

const app = express();
const server = https.createServer({ key: pems.private, cert: pems.cert }, app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// ─── User state ─────────────────────────────────────────────────────────────
const users = new Map(); // socketId → { name, muted }

function userList() {
  return Array.from(users, ([id, u]) => ({ id, ...u }));
}

// ─── Signaling ───────────────────────────────────────────────────────────────
io.on('connection', (socket) => {
  console.log(`[+] ${socket.id} connected`);

  socket.on('user-join', ({ name }) => {
    users.set(socket.id, { name, muted: false });

    // Tell new user about everyone already in the room (so they can call them)
    const existing = userList().filter(u => u.id !== socket.id);
    socket.emit('existing-users', existing);

    // Broadcast updated list to everyone
    io.emit('user-list', userList());
    console.log(`[+] ${name} joined (${users.size} total)`);
  });

  // Relay WebRTC offer to a specific peer
  socket.on('offer', ({ to, offer }) => {
    io.to(to).emit('offer', { from: socket.id, offer });
  });

  // Relay WebRTC answer
  socket.on('answer', ({ to, answer }) => {
    io.to(to).emit('answer', { from: socket.id, answer });
  });

  // Relay ICE candidate
  socket.on('ice-candidate', ({ to, candidate }) => {
    io.to(to).emit('ice-candidate', { from: socket.id, candidate });
  });

  // Mute state changed
  socket.on('mute-toggle', ({ muted }) => {
    const user = users.get(socket.id);
    if (user) {
      user.muted = muted;
      io.emit('user-list', userList());
    }
  });


  // Chat relay — broadcast to all or unicast for DMs
  socket.on('chat-message', ({ to, text }) => {
    const user = users.get(socket.id);
    if (!user || !text || !text.trim()) return;
    const payload = {
      from: socket.id,
      fromName: user.name,
      to: to || null,
      text: text.trim(),
      timestamp: Date.now()
    };
    if (to) {
      io.to(to).emit('chat-message', payload);
      socket.emit('chat-message', payload);
    } else {
      io.emit('chat-message', payload);
    }
  });

  socket.on('disconnect', () => {
    const user = users.get(socket.id);
    users.delete(socket.id);
    io.emit('user-left', { id: socket.id });
    io.emit('user-list', userList());
    console.log(`[-] ${user ? user.name : socket.id} left (${users.size} total)`);
  });
});

// ─── Start server ────────────────────────────────────────────────────────────
function getLanIP() {
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const iface of ifaces) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return '127.0.0.1';
}

const PORT = 3000;
server.listen(PORT, '0.0.0.0', () => {
  const ip = getLanIP();
  console.log('\n╔══════════════════════════════════════════╗');
  console.log('║         LAN Voice Channel Server         ║');
  console.log('╠══════════════════════════════════════════╣');
  console.log(`║  Local:    https://localhost:${PORT}         ║`);
  console.log(`║  Network:  https://${ip}:${PORT}      ║`);
  console.log('╠══════════════════════════════════════════╣');
  console.log('║  Mobile: visit Network URL, tap          ║');
  console.log('║  "Advanced → Proceed" on cert warning    ║');
  console.log('╚══════════════════════════════════════════╝\n');
});

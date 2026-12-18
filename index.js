const fs = require("fs");
const path = require("path");
const { Client } = require("discord.js-selfbot-v13");

const TOKEN_FILE = path.join(__dirname, "token.txt");
const MSG_FILE = path.join(__dirname, "mesaje.json");
const MUIALA_FILE = path.join(__dirname, "muiala.txt");
const CHANNEL_FILE = path.join(__dirname, "channel.json");
const CHANNELS_MULTI_FILE = path.join(__dirname, "channels.json");
const AR_FILE = path.join(__dirname, "autoresponder.json");
const CUSTOM_CMDS_FILE = path.join(__dirname, "custom_commands.json");
const PREFIX = "!";
const RENAME_INTERVAL_MS = 20000;
const DEFAULT_MIN_SEC = 18;
const DEFAULT_MAX_SEC = 32;
const ENABLE_TYPO = false;

const wait = (ms) => new Promise((res) => setTimeout(res, ms));
const rand = (min, max) => min + Math.random() * (max - min);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

function readFileTokens() {
  if (!fs.existsSync(TOKEN_FILE)) {
    return [];
  }

  const raw = fs.readFileSync(TOKEN_FILE, "utf8");
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

function appendTokensToFile(newTokens) {
  const existing = readFileTokens();
  const toAdd = newTokens.filter((t) => t && !existing.includes(t));
  if (!toAdd.length) return existing;

  const currentRaw = fs.existsSync(TOKEN_FILE) ? fs.readFileSync(TOKEN_FILE, "utf8") : "";
  const needsLeadingNewline = currentRaw.length > 0 && !currentRaw.endsWith("\n");
  const chunk = (needsLeadingNewline ? "\n" : "") + toAdd.join("\n") + "\n";

  fs.appendFileSync(TOKEN_FILE, chunk, "utf8");
  return [...existing, ...toAdd];
}

function getInitialToken() {
  const fileTokens = readFileTokens();
  if (fileTokens.length > 0) {
    return fileTokens[0];
  }

  if (process.env.DISCORD_TOKEN && process.env.DISCORD_TOKEN.trim()) {
    const envFirst = process.env.DISCORD_TOKEN
      .trim()
      .split(/[\r\n,]+/)
      .map((t) => t.trim())
      .filter(Boolean)[0];
    if (envFirst) return envFirst;
  }

  return null;
}

async function loginWithEmailPassword(email, password, mfaCode = "") {
  if (typeof fetch !== "function") {
    throw new Error("Node-ul curent nu are global fetch (foloseste Node >= 18).");
  }

  const res = await fetch("https://discord.com/api/v9/auth/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    },
    body: JSON.stringify({
      login: email,
      password,
      undelete: false,
    }),
  });

  const data = await res.json().catch(() => ({}));

  if (data && data.token) {
    return data.token;
  }

  if (data && data.captcha_key) {
    throw new Error("Discord a cerut CAPTCHA la login (nu se poate trece automat din script).");
  }

  if (data && data.mfa && data.ticket) {
    if (!mfaCode) {
      throw new Error("Contul are 2FA activat. Seteaza DISCORD_2FA_CODE sau foloseste un token.");
    }

    const mfaRes = await fetch("https://discord.com/api/v9/auth/mfa/totp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      },
      body: JSON.stringify({
        code: String(mfaCode).trim(),
        ticket: data.ticket,
      }),
    });

    const mfaData = await mfaRes.json().catch(() => ({}));
    if (mfaData && mfaData.token) {
      return mfaData.token;
    }

    throw new Error(`2FA respins: ${mfaData.message || mfaRes.status}`);
  }

  throw new Error(`Login email/parola esuat: ${data.message || res.status}`);
}

function loadMessages() {
  if (!fs.existsSync(MSG_FILE)) {
    const initial = ["salut", "ce faceti"];
    fs.writeFileSync(MSG_FILE, JSON.stringify(initial, null, 2), "utf8");
    return initial;
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(MSG_FILE, "utf8"));
    if (Array.isArray(parsed)) {
      return parsed.map((m) => String(m).trim()).filter(Boolean);
    }
  } catch (_) {}

  return ["salut", "ce faceti"];
}

function saveMessages(list) {
  fs.writeFileSync(MSG_FILE, JSON.stringify(list, null, 2), "utf8");
}

function loadSavedChannelId() {
  if (!fs.existsSync(CHANNEL_FILE)) {
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(CHANNEL_FILE, "utf8"));
    if (parsed && typeof parsed.channelId === "string" && /^\d{15,21}$/.test(parsed.channelId.trim())) {
      return parsed.channelId.trim();
    }
  } catch (_) {}
  return null;
}

function saveChannelId(channelId) {
  if (!channelId) {
    if (fs.existsSync(CHANNEL_FILE)) {
      fs.unlinkSync(CHANNEL_FILE);
    }
    return;
  }
  fs.writeFileSync(CHANNEL_FILE, JSON.stringify({ channelId: String(channelId).trim() }, null, 2), "utf8");
}

function loadMultiChannelIds() {
  if (!fs.existsSync(CHANNELS_MULTI_FILE)) {
    return [];
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(CHANNELS_MULTI_FILE, "utf8"));
    if (Array.isArray(parsed)) {
      return [...new Set(parsed.map((id) => String(id).trim()).filter((id) => /^\d{15,21}$/.test(id)))];
    }
  } catch (_) {}
  return [];
}

function saveMultiChannelIds(ids) {
  const clean = [...new Set((ids || []).map((id) => String(id).trim()).filter((id) => /^\d{15,21}$/.test(id)))];
  if (!clean.length) {
    if (fs.existsSync(CHANNELS_MULTI_FILE)) {
      fs.unlinkSync(CHANNELS_MULTI_FILE);
    }
    return [];
  }
  fs.writeFileSync(CHANNELS_MULTI_FILE, JSON.stringify(clean, null, 2), "utf8");
  return clean;
}

function loadAutoResponders() {
  if (!fs.existsSync(AR_FILE)) {
    return {};
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(AR_FILE, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const clean = {};
      for (const [uid, replies] of Object.entries(parsed)) {
        if (/^\d{15,21}$/.test(String(uid).trim()) && Array.isArray(replies)) {
          const validReplies = replies.map((r) => String(r).trim()).filter(Boolean);
          if (validReplies.length) {
            clean[String(uid).trim()] = validReplies;
          }
        }
      }
      return clean;
    }
  } catch (_) {}
  return {};
}

function saveAutoResponders(mapObj) {
  fs.writeFileSync(AR_FILE, JSON.stringify(mapObj, null, 2), "utf8");
}

function sanitizeCmdName(rawName) {
  return String(rawName || "")
    .trim()
    .toLowerCase()
    .replace(/^!+/, "")
    .replace(/[^a-z0-9_-]+/g, "");
}

function sanitizeFileName(rawFile, fallbackCmd) {
  const base = path.basename(String(rawFile || "").trim()).replace(/[^a-zA-Z0-9._-]+/g, "_");
  if (!base) {
    return `${fallbackCmd}.txt`;
  }
  return base.endsWith(".txt") ? base : `${base}.txt`;
}

function loadCustomCommands() {
  if (!fs.existsSync(CUSTOM_CMDS_FILE)) {
    return {};
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(CUSTOM_CMDS_FILE, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const clean = {};
      for (const [cmd, fileName] of Object.entries(parsed)) {
        const c = sanitizeCmdName(cmd);
        if (c && typeof fileName === "string" && fileName.trim()) {
          clean[c] = sanitizeFileName(fileName, c);
        }
      }
      return clean;
    }
  } catch (_) {}
  return {};
}

function saveCustomCommands(cmdsObj) {
  fs.writeFileSync(CUSTOM_CMDS_FILE, JSON.stringify(cmdsObj, null, 2), "utf8");
}

function ensureCustomCommandFile(fileName) {
  const fullPath = path.join(__dirname, fileName);
  if (!fs.existsSync(fullPath)) {
    fs.writeFileSync(fullPath, "", "utf8");
  }
  return fullPath;
}

function loadLinesFromFile(fileName) {
  const fullPath = ensureCustomCommandFile(fileName);
  const raw = fs.readFileSync(fullPath, "utf8");
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function loadMuialaLines() {
  return loadLinesFromFile(path.basename(MUIALA_FILE));
}

async function quickDelete(msg) {
  await wait(rand(180, 420));
  await msg.delete().catch(() => {});
}

async function sendTempNote(channel, text, ttlMs = 8000) {
  if (!channel) return;
  const note = await channel.send(text).catch(() => null);
  if (!note) return;
  await wait(ttlMs);
  await note.delete().catch(() => {});
}

function applyLightTypo(text) {
  if (!ENABLE_TYPO || text.length < 5 || Math.random() > 0.14) {
    return { text, hadTypo: false };
  }

  const chars = text.split("");
  const idx = Math.floor(rand(1, chars.length - 1));
  const ch = chars[idx];

  if (!/[a-zA-ZăâîșțĂÂÎȘȚ]/.test(ch)) {
    return { text, hadTypo: false };
  }

  if (Math.random() < 0.55) {
    chars.splice(idx, 0, ch);
  } else if (idx + 1 < chars.length) {
    [chars[idx], chars[idx + 1]] = [chars[idx + 1], chars[idx]];
  }

  return { text: chars.join(""), hadTypo: true };
}

function formatBigLine(line) {
  const clean = String(line).replace(/^#+\s*/, "").trim();
  return clean ? `# ${clean}` : "";
}

function sanitizeChannelName(rawName, isTextChannel = true) {
  const trimmed = String(rawName || "").trim();
  if (!trimmed) return "";
  if (!isTextChannel) return trimmed.slice(0, 100);

  return trimmed
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9-_ ]+/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 100);
}

async function parseStartOrMuialaArgs(refChannel, args, defaultMin = DEFAULT_MIN_SEC, defaultMax = DEFAULT_MAX_SEC) {
  const numArgs = [];
  const targetTokens = [];
  let bigFont = false;
  let linesPerMsg = 1;
  let tagMode = "all";

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    const lowerToken = token.toLowerCase();

    if (lowerToken === "big" || lowerToken === "mare") {
      bigFont = true;
      continue;
    }

    if (lowerToken === "first" || lowerToken === "once" || lowerToken === "1tag") {
      tagMode = "first";
      continue;
    }

    if (lowerToken === "all" || lowerToken === "each" || lowerToken === "every") {
      tagMode = "all";
      continue;
    }

    const linesEq = lowerToken.match(/^(?:lines|stack|multi)=(\d+)$/);
    if (linesEq) {
      linesPerMsg = Math.max(1, Math.min(4, parseInt(linesEq[1], 10)));
      continue;
    }

    if (
      (lowerToken === "lines" || lowerToken === "stack" || lowerToken === "multi") &&
      args[i + 1] &&
      /^\d+$/.test(args[i + 1])
    ) {
      linesPerMsg = Math.max(1, Math.min(4, parseInt(args[i + 1], 10)));
      i += 1;
      continue;
    }

    if (/^\d{15,21}$/.test(token)) {
      targetTokens.push(`<@${token}>`);
      continue;
    }

    const mentionMatch = token.match(/^<@!?(\d{15,21})>$/);
    if (mentionMatch) {
      targetTokens.push(`<@${mentionMatch[1]}>`);
      continue;
    }

    if (token.startsWith("@") && token.length > 1) {
      const cleanName = token.slice(1).trim();
      const guild = refChannel && refChannel.guild ? refChannel.guild : null;
      if (guild && cleanName) {
        const lower = cleanName.toLowerCase();
        let member =
          guild.members.cache.find(
            (mem) =>
              mem.user &&
              (mem.user.username.toLowerCase() === lower ||
                (mem.displayName && mem.displayName.toLowerCase() === lower) ||
                (mem.user.globalName && mem.user.globalName.toLowerCase() === lower))
          ) || null;

        if (!member) {
          try {
            const fetched = await guild.members.fetch({ query: cleanName, limit: 2 });
            member = fetched.first() || null;
          } catch (_) {}
        }

        if (member) {
          targetTokens.push(`<@${member.id}>`);
        } else {
          targetTokens.push(token);
        }
      } else {
        targetTokens.push(token);
      }
      continue;
    }

    if (/^\d+(\.\d+)?$/.test(token)) {
      numArgs.push(parseFloat(token));
    }
  }

  let minSec = defaultMin;
  let maxSec = defaultMax;

  if (numArgs.length >= 1) {
    const a = numArgs[0];
    const b = numArgs[1] ?? numArgs[0];
    if (!Number.isNaN(a) && !Number.isNaN(b)) {
      minSec = Math.max(0.2, Math.min(a, b));
      maxSec = Math.max(minSec, Math.max(a, b));
    }
  }

  const uniqueTargets = [...new Set(targetTokens)];
  return { minSec, maxSec, targets: uniqueTargets, bigFont, linesPerMsg, tagMode };
}

class SharedState {
  constructor() {
    this.pool = loadMessages();
    this.savedChannelId = loadSavedChannelId();
    this.multiChannelIds = loadMultiChannelIds();
    this.autoResponders = loadAutoResponders();
    this.arCooldown = new Map();
    this.respondedMsgIds = new Set();
    this.customCommands = loadCustomCommands();
    this.lastMsg = null;
    this.muialaIndex = 0;
    this.customIndices = new Map();
  }

  markResponded(msgId) {
    if (!msgId) return;
    this.respondedMsgIds.add(msgId);
    if (this.respondedMsgIds.size > 2000) {
      const oldest = this.respondedMsgIds.values().next().value;
      this.respondedMsgIds.delete(oldest);
    }
  }

  pickNextRandomSingle() {
    if (!this.pool.length) return null;
    if (this.pool.length === 1) return this.pool[0];

    let candidate = pick(this.pool);
    let tries = 0;
    while (candidate === this.lastMsg && tries < 6) {
      candidate = pick(this.pool);
      tries += 1;
    }
    this.lastMsg = candidate;
    return candidate;
  }

  pickRandomChunk(count) {
    if (!this.pool.length) return null;
    const chunk = [];
    for (let i = 0; i < count; i++) {
      const item = this.pickNextRandomSingle();
      if (item) chunk.push(item);
    }
    return chunk.length ? chunk : null;
  }

  pickSequentialChunkFromArray(lines, count, indexKey) {
    if (!lines.length) return null;
    let idx = this.customIndices.get(indexKey) || 0;
    const chunk = [];
    for (let i = 0; i < count; i++) {
      if (idx >= lines.length) {
        idx = 0;
      }
      chunk.push(lines[idx]);
      idx += 1;
    }
    this.customIndices.set(indexKey, idx);
    return chunk;
  }

  pickMuialaChunk(lines, count) {
    return this.pickSequentialChunkFromArray(lines, count, "__muiala__");
  }
}

class AccountWorker {
  constructor(token, state, manager, credentials = null) {
    this.token = token ? String(token).trim() : null;
    this.credentials = credentials;
    this.state = state;
    this.manager = manager;
    this.client = new Client();

    this.active = false;
    this.mode = null;
    this.customFileName = null;
    this.customCmdName = null;
    this.channels = [];
    this.minSec = DEFAULT_MIN_SEC;
    this.maxSec = DEFAULT_MAX_SEC;
    this.targets = [];
    this.bigFont = false;
    this.linesPerMsg = 1;
    this.tagMode = "all";
    this.firstTagUsed = false;
    this.runId = 0;

    this.renameActive = false;
    this.renameRunId = 0;
    this.voiceChannelId = null;

    this.bindEvents();
  }

  async getChannelById(id) {
    if (!id) return null;
    const cached = this.client.channels.cache.get(id);
    if (cached) return cached;
    try {
      const fetched = await this.client.channels.fetch(id);
      return fetched || null;
    } catch (_) {
      return null;
    }
  }

  async resolveTargetChannels(fallbackChannel) {
    if (Array.isArray(this.state.multiChannelIds) && this.state.multiChannelIds.length > 0) {
      const resolved = [];
      for (const id of this.state.multiChannelIds) {
        const ch = await this.getChannelById(id);
        if (ch && typeof ch.send === "function") {
          resolved.push(ch);
        }
      }
      return resolved;
    }

    if (this.state.savedChannelId) {
      const single = await this.getChannelById(this.state.savedChannelId);
      return single ? [single] : [];
    }

    return fallbackChannel ? [fallbackChannel] : [];
  }

  async resolveSingleTargetChannel(fallbackChannel) {
    if (this.state.savedChannelId) {
      return await this.getChannelById(this.state.savedChannelId);
    }
    return fallbackChannel;
  }

  async joinMutedVoice(voiceChannel) {
    if (!voiceChannel || !voiceChannel.guild) return false;

    try {
      try {
        const { joinVoiceChannel } = require("@discordjs/voice");
        joinVoiceChannel({
          channelId: voiceChannel.id,
          guildId: voiceChannel.guild.id,
          adapterCreator: voiceChannel.guild.voiceAdapterCreator,
          selfMute: true,
          selfDeaf: false,
        });
        this.voiceChannelId = voiceChannel.id;
        return true;
      } catch (_) {}

      if (this.client.voice && typeof this.client.voice.joinChannel === "function") {
        await this.client.voice.joinChannel(voiceChannel, {
          selfMute: true,
          selfDeaf: false,
        });
        this.voiceChannelId = voiceChannel.id;
        return true;
      }

      if (voiceChannel.guild.shard && typeof voiceChannel.guild.shard.send === "function") {
        voiceChannel.guild.shard.send({
          op: 4,
          d: {
            guild_id: voiceChannel.guild.id,
            channel_id: voiceChannel.id,
            self_mute: true,
            self_deaf: false,
          },
        });
        this.voiceChannelId = voiceChannel.id;
        return true;
      }
    } catch (err) {
      console.error("[vc]", err.message || err);
    }

    return false;
  }

  async leaveVoice(guildId = null) {
    try {
      if (this.client.voice && typeof this.client.voice.disconnect === "function") {
        this.client.voice.disconnect();
      }

      const targetGuildId =
        guildId || (this.voiceChannelId ? (await this.getChannelById(this.voiceChannelId))?.guild?.id : null);
      if (targetGuildId) {
        const guild = this.client.guilds.cache.get(targetGuildId);
        if (guild && guild.shard && typeof guild.shard.send === "function") {
          guild.shard.send({
            op: 4,
            d: {
              guild_id: guild.id,
              channel_id: null,
              self_mute: false,
              self_deaf: false,
            },
          });
        }
      }
    } catch (err) {
      console.error("[leavevc]", err.message || err);
    } finally {
      this.voiceChannelId = null;
    }
  }

  buildFinalMessage(items) {
    const tagsStr = this.targets.join(" ").trim();
    const shouldIncludeTagsForItem = () => {
      if (!tagsStr) return false;
      if (this.tagMode === "first") {
        if (!this.firstTagUsed) {
          this.firstTagUsed = true;
          return true;
        }
        return false;
      }
      return true;
    };

    const formattedLines = items.map((rawItem) => {
      const includeTagHere = shouldIncludeTagsForItem();
      const { text } = includeTagHere ? { text: rawItem } : applyLightTypo(rawItem);
      const cleanText = String(text).replace(/^#+\s*/, "").trim();
      const combined = includeTagHere ? `${tagsStr} ${cleanText}`.trim() : cleanText;
      return this.bigFont ? formatBigLine(combined) : combined;
    });

    return { finalText: formattedLines.filter(Boolean).join("\n") };
  }

  async sendToChannels(channels, finalText, budgetMs) {
    if (!finalText.trim()) return;

    const typingCapMs = Math.max(0, Math.min(2200, budgetMs * 0.25));
    if (typingCapMs >= 120) {
      for (const ch of channels) {
        try {
          await ch.sendTyping();
        } catch (_) {}
      }
      await wait(rand(Math.min(120, typingCapMs), typingCapMs));
    }

    for (let i = 0; i < channels.length; i++) {
      await channels[i].send(finalText);
      if (i < channels.length - 1) {
        await wait(rand(150, 450));
      }
    }
  }

  async loop(currentId) {
    while (this.active && currentId === this.runId && Array.isArray(this.channels) && this.channels.length > 0) {
      const cycleStart = Date.now();
      let chunk = null;

      if (this.mode === "muiala") {
        const lines = loadMuialaLines();
        if (!lines.length) {
          this.active = false;
          this.mode = null;
          break;
        }
        chunk = this.state.pickMuialaChunk(lines, this.linesPerMsg);
      } else if (this.mode === "custom" && this.customFileName) {
        const lines = loadLinesFromFile(this.customFileName);
        if (!lines.length) {
          this.active = false;
          this.mode = null;
          break;
        }
        chunk = this.state.pickSequentialChunkFromArray(
          lines,
          this.linesPerMsg,
          `custom:${this.customCmdName}:${this.customFileName}`
        );
      } else {
        chunk = this.state.pickRandomChunk(this.linesPerMsg);
        if (!chunk) {
          this.active = false;
          this.mode = null;
          break;
        }
      }

      const { finalText } = this.buildFinalMessage(chunk);
      const plannedDelayMs = rand(this.minSec, this.maxSec) * 1000;
      let rateLimited = false;

      try {
        await this.sendToChannels(this.channels, finalText, plannedDelayMs);
      } catch (err) {
        if (err && err.code === 429) {
          rateLimited = true;
        }
      }

      if (!this.active || currentId !== this.runId) break;

      const targetDelayMs = rateLimited ? rand(25000, 40000) : plannedDelayMs;
      const elapsedMs = Date.now() - cycleStart;
      const remainingMs = Math.max(0, targetDelayMs - elapsedMs);

      if (remainingMs > 0) {
        await wait(remainingMs);
      }
    }
  }

  async renameLoop(currentRenameId, targetName) {
    while (this.renameActive && currentRenameId === this.renameRunId) {
      const cycleStart = Date.now();
      const targetChannel = await this.resolveSingleTargetChannel(null);
      if (!targetChannel || typeof targetChannel.setName !== "function") {
        this.renameActive = false;
        break;
      }

      try {
        await targetChannel.setName(targetName);
      } catch (err) {
        console.error("[rename]", err.message || err);
      }

      if (!this.renameActive || currentRenameId !== this.renameRunId) break;
      const elapsedMs = Date.now() - cycleStart;
      const remainingMs = Math.max(0, RENAME_INTERVAL_MS - elapsedMs);
      if (remainingMs > 0) {
        await wait(remainingMs);
      }
    }
  }

  async handleAutoResponder(msg) {
    if (!msg || !msg.author || !this.client.user || !msg.channel) return;
    if (this.manager.isBotAccount(msg.author.id)) return;

    const uid = String(msg.author.id);
    const replies = this.state.autoResponders[uid];
    if (!replies || !replies.length) return;

    const dedupKey = `${this.client.user.id}:${msg.id}`;
    if (this.state.respondedMsgIds.has(dedupKey)) return;

    const cdKey = `${this.client.user.id}:${uid}:${msg.channel.id}`;
    const now = Date.now();
    const lastAt = this.state.arCooldown.get(cdKey) || 0;
    if (now - lastAt < 800) return;

    this.state.arCooldown.set(cdKey, now);
    this.state.markResponded(dedupKey);

    const chosen = pick(replies);
    if (!chosen) return;

    msg.channel.sendTyping().catch(() => {});
    await wait(rand(40, 110));

    try {
      await msg.reply({ content: chosen, failIfNotExists: false });
    } catch (_) {
      await msg.channel.send(chosen).catch(() => {});
    }
  }

  stopAll() {
    this.active = false;
    this.mode = null;
    this.customFileName = null;
    this.customCmdName = null;
    this.targets = [];
    this.bigFont = false;
    this.linesPerMsg = 1;
    this.tagMode = "all";
    this.firstTagUsed = false;
    this.channels = [];
    this.runId += 1;
    this.renameActive = false;
    this.renameRunId += 1;
  }

  bindEvents() {
    this.client.on("ready", () => {
      console.log(`[ready] ${this.client.user.tag}`);
    });

    this.client.on("messageUpdate", async (_oldMsg, newMsg) => {
      if (!this.client.user || !newMsg || !newMsg.author) return;
      if (newMsg.author.id !== this.client.user.id) {
        await this.handleAutoResponder(newMsg);
      }
    });

    this.client.on("messageCreate", async (msg) => {
      if (!this.client.user || !msg.author) return;

      if (msg.author.id !== this.client.user.id) {
        await this.handleAutoResponder(msg);
        return;
      }

      const raw = msg.content.trim();
      if (!raw.startsWith(PREFIX)) return;

      const body = raw.slice(PREFIX.length).trim();
      if (!body) return;

      const [cmdRaw, ...args] = body.split(/\s+/);
      const cmd = cmdRaw.toLowerCase();

      if (cmd === "help") {
        await quickDelete(msg);
        await sendTempNote(
          msg.channel,
          "**Comenzi**\n" +
            "`!addtoken <token1> [token2...]` — adauga conturi noi\n" +
            "`!addcmd <nume> [fisier.txt]` — creeaza fisier si comanda noua\n" +
            "`!delcmd <nume>` / `!listcmd` — sterge sau listeaza comenzi custom\n" +
            "`!channel <ID | here | clear>` — canal tinta unic\n" +
            "`!channels <ID1 ID2 ... | add ID | clear>` — mai multe canale\n" +
            "`!vc <ID_VOICE | here>` / `!leavevc` — intra pe voice pe mute / iese\n" +
            "`!rename <nume nou>` / `!stoprename` — rename la 20s pe canalul tinta\n" +
            "`!ar <ID_USER> <r1 | r2>` / `!stopar [ID_USER]` — autoreply la mesaj pe ID user\n" +
            "`!msg m1 | m2 | m3` — salveaza mesajele in json\n" +
            "`!list` — arata mesajele salvate\n" +
            "`!del <nr | all>` — sterge un mesaj sau toate\n" +
            "`!start [min max] [big] [lines=N] [first|all] [id/@tag...]` — random\n" +
            "`!muiala [min max] [big] [lines=N] [first|all] [id/@tag...]` — pe rand din muiala.txt\n" +
            "`!stop` — opreste tot\n" +
            "`!help` — meniul de comenzi",
          10000
        );
      } else if (cmd === "addcmd" || cmd === "cmd") {
        await quickDelete(msg);
        const cleanCmd = sanitizeCmdName(args[0]);
        if (!cleanCmd) {
          await sendTempNote(msg.channel, "Foloseste `!addcmd <nume_comanda> [fisier.txt]`.", 6500);
          return;
        }

        const fileName = sanitizeFileName(args[1], cleanCmd);
        ensureCustomCommandFile(fileName);
        this.state.customCommands[cleanCmd] = fileName;
        saveCustomCommands(this.state.customCommands);
        await sendTempNote(msg.channel, `Comanda \`!${cleanCmd}\` creata -> fisier \`${fileName}\`.`, 7000);
      } else if (cmd === "delcmd") {
        await quickDelete(msg);
        const cleanCmd = sanitizeCmdName(args[0]);
        if (!cleanCmd || !this.state.customCommands[cleanCmd]) {
          await sendTempNote(msg.channel, "Comanda custom nu exista.", 6000);
          return;
        }

        delete this.state.customCommands[cleanCmd];
        saveCustomCommands(this.state.customCommands);
        await sendTempNote(msg.channel, `Comanda \`!${cleanCmd}\` stearsa.`, 6000);
      } else if (cmd === "listcmd") {
        await quickDelete(msg);
        const entries = Object.entries(this.state.customCommands);
        if (!entries.length) {
          await sendTempNote(msg.channel, "Nu ai comenzi custom salvate.", 6000);
          return;
        }
        const text = entries.map(([c, f]) => `\`!${c}\` -> \`${f}\``).join("\n");
        await sendTempNote(msg.channel, `**Comenzi custom:**\n${text}`, 8000);
      } else if (cmd === "addtoken" || cmd === "token") {
        await quickDelete(msg);
        const candidates = args.map((t) => t.trim()).filter(Boolean);
        if (!candidates.length) {
          await sendTempNote(msg.channel, "Foloseste `!addtoken <token>`.", 6000);
          return;
        }

        appendTokensToFile(candidates);
        const addedCount = await this.manager.addAccounts(candidates);
        await sendTempNote(
          msg.channel,
          addedCount > 0 ? `Adaugat si pornit (${addedCount} cont nou).` : "Token deja activ sau invalid.",
          6000
        );
      } else if (cmd === "vc" || cmd === "voice" || cmd === "joinvc") {
        await quickDelete(msg);
        const first = (args[0] || "").trim();
        let targetVoice = null;

        if (!first || first.toLowerCase() === "here") {
          const guild = msg.guild;
          const selfMember = guild && (guild.members.cache.get(this.client.user.id) || guild.members.me);
          targetVoice = selfMember && selfMember.voice ? selfMember.voice.channel : null;
        } else {
          const idMatch = first.match(/^<#?(\d{15,21})>?$/) || first.match(/^(\d{15,21})$/);
          if (idMatch) {
            const ch = await this.getChannelById(idMatch[1]);
            if (
              ch &&
              (ch.type === "GUILD_VOICE" ||
                ch.type === "GUILD_STAGE_VOICE" ||
                ch.type === 2 ||
                ch.type === 13)
            ) {
              targetVoice = ch;
            }
          }
        }

        if (!targetVoice) {
          await sendTempNote(msg.channel, "Canal voice invalid sau negasit.", 6000);
          return;
        }

        const ok = await this.joinMutedVoice(targetVoice);
        if (ok) {
          await sendTempNote(msg.channel, `Conectat pe voice \`${targetVoice.id}\` (mute).`, 6000);
        } else {
          await sendTempNote(msg.channel, "Nu m-am putut conecta pe voice.", 6000);
        }
      } else if (cmd === "leavevc" || cmd === "dc") {
        await quickDelete(msg);
        await this.leaveVoice(msg.guild ? msg.guild.id : null);
        await sendTempNote(msg.channel, "Am iesit de pe voice.", 5000);
      } else if (cmd === "channel" || cmd === "chan" || cmd === "setch") {
        await quickDelete(msg);
        const first = (args[0] || "").trim();

        if (!first || first.toLowerCase() === "here") {
          this.state.savedChannelId = msg.channel.id;
          saveChannelId(this.state.savedChannelId);
          await sendTempNote(msg.channel, `Canal salvat: \`${this.state.savedChannelId}\``, 6000);
          return;
        }

        if (first.toLowerCase() === "clear" || first.toLowerCase() === "reset" || first.toLowerCase() === "off") {
          this.state.savedChannelId = null;
          saveChannelId(null);
          await sendTempNote(msg.channel, "Canalul salvat a fost sters.", 6000);
          return;
        }

        const idMatch = first.match(/^<#?(\d{15,21})>?$/) || first.match(/^(\d{15,21})$/);
        if (!idMatch) {
          await sendTempNote(msg.channel, "ID canal invalid. Foloseste `!channel <ID>` sau `!channel here`.", 6000);
          return;
        }

        this.state.savedChannelId = idMatch[1];
        saveChannelId(this.state.savedChannelId);
        await sendTempNote(msg.channel, `Canal salvat: \`${this.state.savedChannelId}\``, 6000);
      } else if (cmd === "channels" || cmd === "chans" || cmd === "multich") {
        await quickDelete(msg);
        const first = (args[0] || "").trim().toLowerCase();

        if (!first) {
          const info = this.state.multiChannelIds.length
            ? `Multi-chat activ (${this.state.multiChannelIds.length}): \`${this.state.multiChannelIds.join(", ")}\``
            : "Multi-chat este oprit (se foloseste un singur canal).";
          await sendTempNote(msg.channel, info, 7000);
          return;
        }

        if (first === "clear" || first === "reset" || first === "off") {
          this.state.multiChannelIds = saveMultiChannelIds([]);
          await sendTempNote(msg.channel, "Multi-chat oprit. Revine la un singur canal.", 6000);
          return;
        }

        if (first === "add") {
          const added = [];
          for (const tok of args.slice(1)) {
            const m = tok.match(/^<#?(\d{15,21})>?$/) || tok.match(/^(\d{15,21})$/);
            if (m) added.push(m[1]);
          }
          if (!added.length) {
            await sendTempNote(msg.channel, "Da cel putin un ID valid dupa `!channels add`.", 6000);
            return;
          }
          this.state.multiChannelIds = saveMultiChannelIds([...this.state.multiChannelIds, ...added]);
          await sendTempNote(
            msg.channel,
            `Canale active (${this.state.multiChannelIds.length}): \`${this.state.multiChannelIds.join(", ")}\``,
            7000
          );
          return;
        }

        const ids = [];
        for (const tok of args) {
          const m = tok.match(/^<#?(\d{15,21})>?$/) || tok.match(/^(\d{15,21})$/);
          if (m) ids.push(m[1]);
        }

        if (!ids.length) {
          await sendTempNote(
            msg.channel,
            "Foloseste `!channels <ID1 ID2 ...>`, `!channels add <ID>` sau `!channels clear`.",
            6500
          );
          return;
        }

        this.state.multiChannelIds = saveMultiChannelIds(ids);
        await sendTempNote(
          msg.channel,
          `Multi-chat setat (${this.state.multiChannelIds.length}): \`${this.state.multiChannelIds.join(", ")}\``,
          7000
        );
      } else if (cmd === "rename" || cmd === "rn") {
        await quickDelete(msg);
        const rawNewName = body.slice(cmdRaw.length).trim();
        if (!rawNewName) {
          await sendTempNote(msg.channel, "Foloseste `!rename <nume nou>`.", 6000);
          return;
        }

        const targetChannel = await this.resolveSingleTargetChannel(msg.channel);
        if (!targetChannel || typeof targetChannel.setName !== "function") {
          await sendTempNote(msg.channel, "Nu pot redenumi canalul tinta.", 6000);
          return;
        }

        if (!this.state.savedChannelId) {
          this.state.savedChannelId = targetChannel.id;
          saveChannelId(this.state.savedChannelId);
        }

        const isText =
          targetChannel.type === "GUILD_TEXT" ||
          targetChannel.type === "GUILD_NEWS" ||
          targetChannel.type === 0 ||
          targetChannel.type === 5;
        const cleanName = sanitizeChannelName(rawNewName, isText);
        if (!cleanName) {
          await sendTempNote(msg.channel, "Nume invalid pentru canal.", 6000);
          return;
        }

        this.renameActive = true;
        this.renameRunId += 1;
        this.renameLoop(this.renameRunId, cleanName);
      } else if (cmd === "stoprename") {
        this.renameActive = false;
        this.renameRunId += 1;
        await quickDelete(msg);
      } else if (cmd === "ar" || cmd === "autoreply") {
        await quickDelete(msg);
        const rawTarget = (args[0] || "").trim();
        const idMatch = rawTarget.match(/^<@!?(\d{15,21})>$/) || rawTarget.match(/^(\d{15,21})$/);
        if (!idMatch) {
          await sendTempNote(msg.channel, "Foloseste `!ar <ID_USER> <rasp1 | rasp2>`.", 6500);
          return;
        }

        const targetUserId = idMatch[1];
        const afterCmd = body.slice(cmdRaw.length).trim();
        const afterId = afterCmd.slice(rawTarget.length).trim();
        const replies = afterId
          .split("|")
          .map((s) => s.trim())
          .filter(Boolean);

        if (!replies.length) {
          await sendTempNote(msg.channel, "Pune cel putin un mesaj de raspuns dupa ID.", 6500);
          return;
        }

        this.state.autoResponders[targetUserId] = replies;
        saveAutoResponders(this.state.autoResponders);
        await sendTempNote(msg.channel, `Autoreply setat pe \`${targetUserId}\` (${replies.length} raspunsuri).`, 6500);
      } else if (cmd === "stopar") {
        await quickDelete(msg);
        const rawTarget = (args[0] || "").trim();
        if (!rawTarget || rawTarget.toLowerCase() === "all") {
          this.state.autoResponders = {};
          saveAutoResponders(this.state.autoResponders);
          await sendTempNote(msg.channel, "Toate autoreply-urile au fost oprite.", 6000);
          return;
        }

        const idMatch = rawTarget.match(/^<@!?(\d{15,21})>$/) || rawTarget.match(/^(\d{15,21})$/);
        if (!idMatch) {
          await sendTempNote(msg.channel, "ID user invalid pentru `!stopar`.", 6000);
          return;
        }

        delete this.state.autoResponders[idMatch[1]];
        saveAutoResponders(this.state.autoResponders);
        await sendTempNote(msg.channel, `Autoreply oprit pentru \`${idMatch[1]}\`.`, 6000);
      } else if (cmd === "msg") {
        const textPart = body.slice(cmdRaw.length).trim();
        const items = textPart
          .split("|")
          .map((s) => s.trim())
          .filter(Boolean);

        if (items.length > 0) {
          this.state.pool = items;
          saveMessages(this.state.pool);
        }
        await quickDelete(msg);
      } else if (cmd === "list") {
        await quickDelete(msg);
        if (!this.state.pool.length) {
          await sendTempNote(msg.channel, "Nu ai mesaje salvate in fisier.", 6000);
          return;
        }
        const lines = this.state.pool.map((m, idx) => `${idx + 1}. ${m}`).join("\n");
        await sendTempNote(msg.channel, `**Mesaje salvate:**\n${lines}`, 9000);
      } else if (cmd === "del") {
        await quickDelete(msg);
        const target = (args[0] || "").toLowerCase();

        if (!target) {
          await sendTempNote(msg.channel, "Foloseste `!del <nr>` sau `!del all`.", 6000);
          return;
        }

        if (target === "all" || target === "*") {
          this.state.pool = [];
          saveMessages(this.state.pool);
          this.manager.stopAllWorkers("random");
          await sendTempNote(msg.channel, "Toate mesajele din lista au fost sterse.", 6000);
          return;
        }

        const num = parseInt(target, 10);
        if (Number.isNaN(num) || num < 1 || num > this.state.pool.length) {
          await sendTempNote(msg.channel, `Numar invalid (1-${this.state.pool.length}).`, 6000);
          return;
        }

        this.state.pool.splice(num - 1, 1);
        saveMessages(this.state.pool);
        await sendTempNote(msg.channel, `Sters #${num}.`, 6000);
      } else if (cmd === "start") {
        const targetChannels = await this.resolveTargetChannels(msg.channel);
        if (!targetChannels.length) {
          await quickDelete(msg);
          await sendTempNote(msg.channel, "Nu pot accesa canalul sau canalele tinta.", 6000);
          return;
        }

        const parsed = await parseStartOrMuialaArgs(targetChannels[0], args, DEFAULT_MIN_SEC, DEFAULT_MAX_SEC);
        this.minSec = parsed.minSec;
        this.maxSec = parsed.maxSec;
        this.targets = parsed.targets;
        this.bigFont = parsed.bigFont;
        this.linesPerMsg = parsed.linesPerMsg;
        this.tagMode = parsed.tagMode;
        this.firstTagUsed = false;

        if (!this.state.pool.length) {
          await quickDelete(msg);
          await sendTempNote(msg.channel, "Lista este goala. Adauga mesaje cu `!msg ...`", 6000);
          return;
        }

        this.channels = targetChannels;
        this.mode = "random";
        this.customFileName = null;
        this.customCmdName = null;
        this.active = true;
        this.runId += 1;

        await quickDelete(msg);
        this.loop(this.runId);
      } else if (cmd === "muiala") {
        const lines = loadMuialaLines();
        if (!lines.length) {
          await quickDelete(msg);
          await sendTempNote(
            msg.channel,
            "Fisierul `muiala.txt` este gol sau lipseste. Pune mesaje cate unul pe rand in `muiala.txt`.",
            7000
          );
          return;
        }

        const targetChannels = await this.resolveTargetChannels(msg.channel);
        if (!targetChannels.length) {
          await quickDelete(msg);
          await sendTempNote(msg.channel, "Nu pot accesa canalul sau canalele tinta.", 6000);
          return;
        }

        const parsed = await parseStartOrMuialaArgs(targetChannels[0], args, DEFAULT_MIN_SEC, DEFAULT_MAX_SEC);
        this.minSec = parsed.minSec;
        this.maxSec = parsed.maxSec;
        this.targets = parsed.targets;
        this.bigFont = parsed.bigFont;
        this.linesPerMsg = parsed.linesPerMsg;
        this.tagMode = parsed.tagMode;
        this.firstTagUsed = false;
        this.state.customIndices.set("__muiala__", 0);
        this.channels = targetChannels;
        this.mode = "muiala";
        this.customFileName = null;
        this.customCmdName = null;
        this.active = true;
        this.runId += 1;

        await quickDelete(msg);
        this.loop(this.runId);
      } else if (this.state.customCommands[cmd]) {
        const fileName = this.state.customCommands[cmd];
        const lines = loadLinesFromFile(fileName);
        if (!lines.length) {
          await quickDelete(msg);
          await sendTempNote(msg.channel, `Fisierul \`${fileName}\` este gol.`, 6500);
          return;
        }

        const targetChannels = await this.resolveTargetChannels(msg.channel);
        if (!targetChannels.length) {
          await quickDelete(msg);
          await sendTempNote(msg.channel, "Nu pot accesa canalul sau canalele tinta.", 6000);
          return;
        }

        const parsed = await parseStartOrMuialaArgs(targetChannels[0], args, DEFAULT_MIN_SEC, DEFAULT_MAX_SEC);
        this.minSec = parsed.minSec;
        this.maxSec = parsed.maxSec;
        this.targets = parsed.targets;
        this.bigFont = parsed.bigFont;
        this.linesPerMsg = parsed.linesPerMsg;
        this.tagMode = parsed.tagMode;
        this.firstTagUsed = false;
        this.state.customIndices.set(`custom:${cmd}:${fileName}`, 0);
        this.channels = targetChannels;
        this.mode = "custom";
        this.customFileName = fileName;
        this.customCmdName = cmd;
        this.active = true;
        this.runId += 1;

        await quickDelete(msg);
        this.loop(this.runId);
      } else if (cmd === "stop") {
        this.stopAll();
        await quickDelete(msg);
      }
    });

    this.client.on("error", (err) => {
      console.error("[eroare]", err.message || err);
    });
  }

  async resolveToken() {
    if (this.token) {
      return this.token;
    }

    if (this.credentials && this.credentials.email && this.credentials.password) {
      const token = await loginWithEmailPassword(
        this.credentials.email,
        this.credentials.password,
        this.credentials.mfaCode
      );
      this.token = token;
      return token;
    }

    throw new Error("Nu am gasit token, email/parola sau DISCORD_TOKEN.");
  }

  async loginOnceOrRetry() {
    while (true) {
      try {
        const activeToken = await this.resolveToken();
        await this.client.login(activeToken);
        return true;
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        console.error("[login]", msg);
        if (msg.includes("CAPTCHA") || msg.includes("2FA respins")) {
          await wait(60000);
        } else {
          await wait(15000);
        }
      }
    }
  }
}

class MultiSelfBotManager {
  constructor() {
    this.state = new SharedState();
    this.workers = [];
  }

  isBotAccount(userId) {
    return this.workers.some((w) => w.client && w.client.user && w.client.user.id === userId);
  }

  stopAllWorkers(onlyMode = null) {
    for (const w of this.workers) {
      if (!onlyMode || w.mode === onlyMode) {
        w.stopAll();
      }
    }
  }

  async addAccounts(tokens) {
    let added = 0;
    for (const tok of tokens) {
      const clean = String(tok || "").trim();
      if (!clean) continue;
      if (this.workers.some((w) => w.token === clean)) continue;

      const worker = new AccountWorker(clean, this.state, this);
      this.workers.push(worker);
      added += 1;
      worker.loginOnceOrRetry().catch((err) => {
        console.error("[login]", err.message || err);
      });
    }
    return added;
  }

  async start() {
    const primaryToken = getInitialToken();
    const email = (process.env.DISCORD_EMAIL || "").trim();
    const password = (process.env.DISCORD_PASSWORD || "").trim();
    const mfaCode = (process.env.DISCORD_2FA_CODE || "").trim();

    const credentials = email && password ? { email, password, mfaCode } : null;
    const primaryWorker = new AccountWorker(primaryToken, this.state, this, credentials);
    this.workers.push(primaryWorker);
    await primaryWorker.loginOnceOrRetry();
  }
}

new MultiSelfBotManager().start().catch((err) => {
  console.error("[eroare]", err.message || err);
});

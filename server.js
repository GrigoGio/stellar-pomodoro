const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const path = require('path');

const PORT = process.env.PORT || 8000;

// ── State ─────────────────────────────────────────────────────────────────────
const state = {
  phase: 'setup',           // 'setup' | 'study' | 'paused_study' | 'break' | 'paused_break' | 'completed'
  timerRunning: false,
  totalSessions: 4,
  currentSessionIndex: 0,
  baseStudyMs: 0,
  baseBreakMs: 0,
  remainingMs: 0,
  accumulatedPauseMs: 0,
  endTimeTs: 0,             // epoch ms when current phase ends
  pauseStartedTs: 0,        // epoch ms when pause began
};

// ── Helpers ───────────────────────────────────────────────────────────────────
const now = () => Date.now();

function buildPayload() {
  const n = now();
  let dynRemaining = state.remainingMs;
  if (state.timerRunning && state.endTimeTs > 0) {
    dynRemaining = Math.max(0, state.endTimeTs - n);
  }
  let dynPause = state.accumulatedPauseMs;
  if (state.phase === 'paused_study' && state.pauseStartedTs > 0) {
    dynPause += (n - state.pauseStartedTs);
  }
  return JSON.stringify({
    type: 'STATE_UPDATE',
    state: state.phase,
    timerRunning: state.timerRunning,
    totalSessions: state.totalSessions,
    currentSessionIndex: state.currentSessionIndex,
    remainingTimeMs: Math.round(dynRemaining),
    accumulatedPauseTimeMs: Math.round(dynPause),
    endTimeTimestamp: state.endTimeTs,
    pauseStartedTimestamp: state.pauseStartedTs,
    baseBreakDurationMs: state.baseBreakMs,
    baseStudyDurationMs: state.baseStudyMs,
  });
}

// ── Broadcast ─────────────────────────────────────────────────────────────────
function broadcast() {
  const payload = buildPayload();
  wss.clients.forEach(client => {
    if (client.readyState === 1 /* OPEN */) {
      client.send(payload);
    }
  });
}

// ── State machine ─────────────────────────────────────────────────────────────
function applyMessage(msg) {
  const n = now();
  switch (msg.type) {
    case 'START':
      state.phase               = 'study';
      state.timerRunning        = true;
      state.totalSessions       = parseInt(msg.totalSessions, 10);
      state.baseStudyMs         = Number(msg.baseStudyDurationMs);
      state.baseBreakMs         = Number(msg.baseBreakDurationMs);
      state.currentSessionIndex = 0;
      state.accumulatedPauseMs  = 0;
      state.pauseStartedTs      = 0;
      state.remainingMs         = state.baseStudyMs;
      state.endTimeTs           = n + state.baseStudyMs;
      break;

    case 'TOGGLE_PLAY_PAUSE':
      if (state.phase === 'study') {
        state.phase          = 'paused_study';
        state.timerRunning   = false;
        state.pauseStartedTs = n;
        state.remainingMs    = Math.max(0, state.endTimeTs - n);
      } else if (state.phase === 'paused_study') {
        state.accumulatedPauseMs += (n - state.pauseStartedTs);
        state.phase          = 'study';
        state.timerRunning   = true;
        state.endTimeTs      = n + state.remainingMs;
      } else if (state.phase === 'break') {
        state.phase        = 'paused_break';
        state.timerRunning = false;
        state.remainingMs  = Math.max(0, state.endTimeTs - n);
      } else if (state.phase === 'paused_break') {
        state.phase        = 'break';
        state.timerRunning = true;
        state.endTimeTs    = n + state.remainingMs;
      } else if (state.phase === 'completed') {
        state.phase        = 'setup';
        state.timerRunning = false;
      }
      break;

    case 'RESET':
      state.phase               = 'setup';
      state.timerRunning        = false;
      state.currentSessionIndex = 0;
      state.remainingMs         = 0;
      state.accumulatedPauseMs  = 0;
      state.endTimeTs           = 0;
      state.pauseStartedTs      = 0;
      break;

    case 'SKIP_MIN':
      if (state.timerRunning) {
        state.endTimeTs = Math.max(now(), state.endTimeTs - 60_000);
      } else {
        state.remainingMs = Math.max(0, state.remainingMs - 60_000);
      }
      break;

    case 'FINISH_PHASE':
      if (state.timerRunning) state.endTimeTs = now();
      else state.remainingMs = 0;
      break;
  }
}

// ── Phase auto-transitions ─────────────────────────────────────────────────────
function checkTransitions() {
  if (!state.timerRunning) return false;
  const n = now();
  if (n < state.endTimeTs) return false;

  if (state.phase === 'study') {
    state.phase = 'break';
    const adj   = Math.max(60_000, state.baseBreakMs - state.accumulatedPauseMs);
    state.endTimeTs  = n + adj;
    state.remainingMs = adj;
    return true;
  }

  if (state.phase === 'break') {
    state.currentSessionIndex++;
    if (state.currentSessionIndex >= state.totalSessions) {
      state.phase        = 'completed';
      state.timerRunning = false;
      state.remainingMs  = 0;
    } else {
      state.phase              = 'study';
      state.accumulatedPauseMs = 0;
      state.endTimeTs          = n + state.baseStudyMs;
      state.remainingMs        = state.baseStudyMs;
    }
    return true;
  }
  return false;
}

// Tick every 200ms for auto-transitions
setInterval(() => {
  if (checkTransitions()) broadcast();
}, 200);

// ── Express + HTTP server ─────────────────────────────────────────────────────
const app = express();
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);

// ── WebSocket server ──────────────────────────────────────────────────────────
const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  // Send current state immediately to the new joiner
  ws.send(buildPayload());

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString());
      applyMessage(msg);
      broadcast();
    } catch (e) {
      console.error('Bad message:', e.message);
    }
  });

  ws.on('error', () => {}); // Ignore disconnection errors
});

// ── Start ─────────────────────────────────────────────────────────────────────
server.listen(PORT, '0.0.0.0', () => {
  const interfaces = require('os').networkInterfaces();
  let lanIP = 'your-ip';
  Object.values(interfaces).flat().forEach(i => {
    if (i.family === 'IPv4' && !i.internal) lanIP = i.address;
  });

  console.log('\n===================================');
  console.log(' Stellar Pomodoro - Shared Server');
  console.log('===================================');
  console.log(`  Local:  http://localhost:${PORT}/`);
  console.log(`  LAN:    http://${lanIP}:${PORT}/`);
  console.log('===================================\n');
});

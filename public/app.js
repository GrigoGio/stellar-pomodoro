/**
 * Stellar Pomodoro - Shared Multi-user Client Logic
 * Handles WebSocket synchronization, timestamp-based animation clocks, and custom popup dialogs.
 */

// --- Global App State ---
let state = 'setup'; // 'setup', 'study', 'paused_study', 'break', 'paused_break', 'completed'
let totalSessions = 4;
let currentSessionIndex = 0;
let baseStudyDurationMs = 0;
let baseBreakDurationMs = 0;

let remainingTimeMs = 0;
let currentPhaseTotalDurationMs = 0;
let accumulatedPauseTimeMs = 0;
let wasRunningBeforeModal = false;

// Precision Clock Tick
let animationFrameId = null;

// SVG Circle Constants
const CIRCLE_CIRCUMFERENCE = 552.92;

// --- DOM Elements ---
const setupScreen = document.getElementById('setup-screen');
const timerScreen = document.getElementById('timer-screen');
const setupForm = document.getElementById('setup-form');
const inputStudyTime = document.getElementById('input-study-time');
const inputSessions = document.getElementById('input-sessions');
const inputBreakTime = document.getElementById('input-break-time');
const toggleSound = document.getElementById('toggle-sound');
const btnStart = document.getElementById('btn-start');

const timerStateBadge = document.getElementById('timer-state-badge');
const sessionIndicator = document.getElementById('session-indicator');
const progressBar = document.getElementById('progress-bar');
const timeDisplay = document.getElementById('time-display');
const timeSubLabel = document.getElementById('time-sub-label');
const pauseDisplay = document.getElementById('pause-display');
const breakDeductDisplay = document.getElementById('break-deduct-display');

const btnPlayPause = document.getElementById('btn-play-pause');
const playPauseIcon = document.getElementById('play-pause-icon');
const btnStop = document.getElementById('btn-stop');
const dotsContainer = document.getElementById('dots-container');

// Custom Confirmation Modal
const customModal = document.getElementById('custom-modal');
const modalConfirmInput = document.getElementById('modal-confirm-input');
const btnModalCancel = document.getElementById('btn-modal-cancel');
const btnModalConfirm = document.getElementById('btn-modal-confirm');

// Debug Elements
const debugToggle = document.getElementById('debug-toggle');
const debugPanel = document.getElementById('debug-panel');
const debugSpeed10x = document.getElementById('debug-speed-10x');
const debugSpeed100x = document.getElementById('debug-speed-100x');
const debugSkipMin = document.getElementById('debug-skip-min');
const debugFinishPhase = document.getElementById('debug-finish-phase');

// --- Web Audio API Synth Engine ---
let audioCtx = null;

function initAudio() {
    if (!audioCtx) {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (audioCtx.state === 'suspended') {
        audioCtx.resume();
    }
}

function playChime(type) {
    if (!toggleSound.checked) return;
    
    try {
        initAudio();
        const now = audioCtx.currentTime;
        
        if (type === 'success') {
            const notes = [261.63, 329.63, 392.00, 523.25];
            notes.forEach((freq, index) => {
                const osc = audioCtx.createOscillator();
                const gainNode = audioCtx.createGain();
                osc.type = 'sine';
                osc.frequency.value = freq;
                gainNode.gain.setValueAtTime(0, now + index * 0.12);
                gainNode.gain.linearRampToValueAtTime(0.15, now + index * 0.12 + 0.05);
                gainNode.gain.exponentialRampToValueAtTime(0.0001, now + index * 0.12 + 0.5);
                osc.connect(gainNode);
                gainNode.connect(audioCtx.destination);
                osc.start(now + index * 0.12);
                osc.stop(now + index * 0.12 + 0.5);
            });
        } else if (type === 'alert') {
            const notes = [440.00, 554.37, 440.00, 554.37];
            notes.forEach((freq, index) => {
                const osc = audioCtx.createOscillator();
                const gainNode = audioCtx.createGain();
                osc.type = 'triangle';
                osc.frequency.value = freq;
                gainNode.gain.setValueAtTime(0, now + index * 0.15);
                gainNode.gain.linearRampToValueAtTime(0.12, now + index * 0.15 + 0.03);
                gainNode.gain.exponentialRampToValueAtTime(0.0001, now + index * 0.15 + 0.35);
                osc.connect(gainNode);
                gainNode.connect(audioCtx.destination);
                osc.start(now + index * 0.15);
                osc.stop(now + index * 0.15 + 0.4);
            });
        } else if (type === 'click') {
            const osc = audioCtx.createOscillator();
            const gainNode = audioCtx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(120, now);
            osc.frequency.exponentialRampToValueAtTime(600, now + 0.05);
            gainNode.gain.setValueAtTime(0.05, now);
            gainNode.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
            osc.connect(gainNode);
            gainNode.connect(audioCtx.destination);
            osc.start(now);
            osc.stop(now + 0.07);
        }
    } catch (err) {
        console.error('Audio chime error:', err);
    }
}

// --- WebSocket Sync Engine ---
const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
const wsUrl = `${protocol}//${window.location.host}/`;
let socket = null;
let reconnectTimeout = null;

function connectWebSocket() {
    socket = new WebSocket(wsUrl);
    
    socket.onopen = () => {
        console.log('Connected to shared Pomodoro WebSocket server');
    };
    
    socket.onmessage = (event) => {
        try {
            const data = JSON.parse(event.data);
            if (data.type === 'STATE_UPDATE') {
                handleStateUpdate(data);
            }
        } catch (err) {
            console.error('Error parsing socket message:', err);
        }
    };
    
    socket.onclose = () => {
        console.warn('Disconnected from server, retrying in 2 seconds...');
        clearTimeout(reconnectTimeout);
        reconnectTimeout = setTimeout(connectWebSocket, 2000);
    };
    
    socket.onerror = (err) => {
        console.error('WebSocket error:', err);
        socket.close();
    };
}

// Start Connection
connectWebSocket();

// Dispatch WS Action helper
function dispatchAction(action) {
    if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(action));
    } else {
        console.error('Cannot send command. WebSocket is not open.');
    }
}

// --- UI Toggle Screens ---
function showSetupUI() {
    dotsContainer.innerHTML = '';
    timerScreen.classList.add('hidden');
    setupScreen.classList.remove('hidden');
    document.body.className = 'theme-study';
}

function showTimerUI() {
    setupScreen.classList.add('hidden');
    timerScreen.classList.remove('hidden');
}

/**
 * Handle state changes synchronized from the server
 */
function handleStateUpdate(data) {
    const prevState = state;
    state = data.state;
    totalSessions = data.totalSessions;
    currentSessionIndex = data.currentSessionIndex;
    baseStudyDurationMs = data.baseStudyDurationMs;
    baseBreakDurationMs = data.baseBreakDurationMs;
    accumulatedPauseTimeMs = data.accumulatedPauseTimeMs;

    // Transition sound triggers
    if (prevState !== state) {
        if (state === 'break') {
            playChime('success');
        } else if (state === 'study' && prevState !== 'paused_study') {
            playChime('alert');
        } else if (state === 'completed') {
            playChime('success');
        }
    }

    if (state === 'setup') {
        showSetupUI();
        stopTimerLoop();
        return;
    }

    showTimerUI();

    // Rebuild dots track panel if needed
    if (dotsContainer.children.length !== totalSessions) {
        buildTrackerDots();
    }
    updateTrackerDots();

    // Handle CSS layout styles for active states
    if (state === 'study') {
        document.body.className = 'theme-study';
        timerStateBadge.textContent = 'Study Focus';
        timerStateBadge.className = 'timer-state-tag';
        timeSubLabel.textContent = 'Focusing';
        document.getElementById('pause-cell').classList.remove('alert-glow');
        currentPhaseTotalDurationMs = baseStudyDurationMs;
    } else if (state === 'paused_study') {
        document.body.className = 'theme-paused';
        timerStateBadge.textContent = 'Focus Paused';
        timeSubLabel.textContent = 'Study Paused';
        document.getElementById('pause-cell').classList.add('alert-glow');
        currentPhaseTotalDurationMs = baseStudyDurationMs;
    } else if (state === 'break') {
        document.body.className = 'theme-break';
        timerStateBadge.textContent = 'Short Break';
        timerStateBadge.className = 'timer-state-tag';
        timeSubLabel.textContent = 'Relaxing';
        document.getElementById('pause-cell').classList.remove('alert-glow');
        
        // Calculate break duration
        const minBreakLimitMs = 60 * 1000;
        currentPhaseTotalDurationMs = Math.max(minBreakLimitMs, baseBreakDurationMs - accumulatedPauseTimeMs);
    } else if (state === 'paused_break') {
        document.body.className = 'theme-paused';
        timerStateBadge.textContent = 'Break Paused';
        timeSubLabel.textContent = 'Break Paused';
        
        const minBreakLimitMs = 60 * 1000;
        currentPhaseTotalDurationMs = Math.max(minBreakLimitMs, baseBreakDurationMs - accumulatedPauseTimeMs);
    } else if (state === 'completed') {
        document.body.className = 'theme-break';
        timerStateBadge.textContent = 'Finished';
        timerStateBadge.className = 'timer-state-tag';
        timeSubLabel.textContent = 'Well Done!';
        timeDisplay.textContent = 'Done!';
        stopTimerLoop();
        return;
    }

    sessionIndicator.textContent = `Session ${currentSessionIndex + 1} of ${totalSessions}`;
    updatePlayPauseButtonIcon(data.timerRunning);

    // Sync client local countdown clock
    if (data.timerRunning) {
        remainingTimeMs = Math.max(0, data.endTimeTimestamp - Date.now());
        startTimerLoop(data.endTimeTimestamp);
    } else {
        stopTimerLoop();
        remainingTimeMs = data.remainingTimeMs;
        renderUI();
    }
}

// --- Precise Render Loop ---
function startTimerLoop(endTimeTimestamp) {
    if (animationFrameId) {
        cancelAnimationFrame(animationFrameId);
    }
    animationFrameId = requestAnimationFrame(() => {
        timerTick(endTimeTimestamp);
    });
}

function stopTimerLoop() {
    if (animationFrameId) {
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
    }
}

function timerTick(endTimeTimestamp) {
    if (state === 'setup' || state === 'completed') {
        stopTimerLoop();
        return;
    }

    remainingTimeMs = Math.max(0, endTimeTimestamp - Date.now());
    renderUI();

    if (remainingTimeMs > 0 && (state === 'study' || state === 'break')) {
        animationFrameId = requestAnimationFrame(() => {
            timerTick(endTimeTimestamp);
        });
    } else {
        stopTimerLoop();
    }
}

/**
 * Refreshes UI components
 */
function renderUI() {
    // 1. Digital Clock
    timeDisplay.textContent = formatTime(remainingTimeMs);

    // 2. Circular SVG Progress Ring
    let ratio = 0;
    if (currentPhaseTotalDurationMs > 0) {
        ratio = Math.max(0, Math.min(1, remainingTimeMs / currentPhaseTotalDurationMs));
    }
    const offset = CIRCLE_CIRCUMFERENCE - (ratio * CIRCLE_CIRCUMFERENCE);
    progressBar.style.strokeDashoffset = offset;

    // 3. Status Panels
    pauseDisplay.textContent = formatTime(accumulatedPauseTimeMs);

    const minBreakLimitMs = 60 * 1000;
    const adjustedBreakMs = Math.max(minBreakLimitMs, baseBreakDurationMs - accumulatedPauseTimeMs);
    
    if (state === 'study' || state === 'paused_study') {
        const baseMin = baseBreakDurationMs / 60000;
        breakDeductDisplay.innerHTML = `<span class="highlight">${formatTime(adjustedBreakMs)}</span> <span style="font-size:0.75rem; color:var(--text-dim);">/ ${baseMin}m</span>`;
    } else {
        breakDeductDisplay.innerHTML = `<span class="highlight">Active</span>`;
    }
}

function formatTime(ms) {
    if (ms < 0) ms = 0;
    const totalSecs = Math.floor(ms / 1000);
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

function buildTrackerDots() {
    dotsContainer.innerHTML = '';
    for (let i = 0; i < totalSessions; i++) {
        const dot = document.createElement('div');
        dot.className = 'dot';
        dotsContainer.appendChild(dot);
    }
}

function updateTrackerDots() {
    const dots = dotsContainer.querySelectorAll('.dot');
    dots.forEach((dot, index) => {
        dot.className = 'dot';
        if (index < currentSessionIndex) {
            dot.classList.add('completed');
        } else if (index === currentSessionIndex) {
            dot.classList.add('active');
        }
    });
}

function updatePlayPauseButtonIcon(timerRunning) {
    if (timerRunning) {
        playPauseIcon.className = 'fa-solid fa-pause';
        btnPlayPause.title = 'Pause Timer';
    } else {
        playPauseIcon.className = 'fa-solid fa-play';
        btnPlayPause.title = 'Resume Timer';
    }
    if (state === 'completed') {
        playPauseIcon.className = 'fa-solid fa-redo';
        btnPlayPause.title = 'Restart Session';
    }
}

// --- Interactive Click Events ---

btnStart.addEventListener('click', (e) => {
    e.preventDefault();
    if (setupForm.reportValidity()) {
        playChime('click');
        const studyMin = parseInt(inputStudyTime.value, 10);
        const sessionsVal = parseInt(inputSessions.value, 10);
        const breakMin = parseInt(inputBreakTime.value, 10);
        
        dispatchAction({
            type: 'START',
            totalSessions: sessionsVal,
            baseStudyDurationMs: studyMin * 60 * 1000,
            baseBreakDurationMs: breakMin * 60 * 1000
        });
    }
});

btnPlayPause.addEventListener('click', () => {
    playChime('click');
    dispatchAction({ type: 'TOGGLE_PLAY_PAUSE' });
});

// Modal Actions (Stop click)
btnStop.addEventListener('click', () => {
    playChime('click');
    
    // Automatically pause timer if running
    const isRunning = (state === 'study' || state === 'break');
    if (isRunning) {
        dispatchAction({ type: 'TOGGLE_PLAY_PAUSE' });
        wasRunningBeforeModal = true;
    } else {
        wasRunningBeforeModal = false;
    }
    
    // Show Modal
    modalConfirmInput.value = '';
    btnModalConfirm.disabled = true;
    customModal.classList.remove('hidden');
    modalConfirmInput.focus();
});

modalConfirmInput.addEventListener('input', () => {
    const val = modalConfirmInput.value.trim().replace(/^['"]|['"]$/g, '').toLowerCase();
    btnModalConfirm.disabled = (val !== 'yes');
});

btnModalCancel.addEventListener('click', () => {
    playChime('click');
    customModal.classList.add('hidden');
    
    // Resume timer if it was running before opening modal
    if (wasRunningBeforeModal) {
        dispatchAction({ type: 'TOGGLE_PLAY_PAUSE' });
    }
});

btnModalConfirm.addEventListener('click', () => {
    playChime('click');
    customModal.classList.add('hidden');
    dispatchAction({ type: 'RESET' });
});

// Spacebar Keydown
window.addEventListener('keydown', (e) => {
    // If confirmation modal is open, disable spacebar toggle
    if (customModal && !customModal.classList.contains('hidden')) {
        return;
    }

    if (e.code === 'Space') {
        e.preventDefault();
        if (state !== 'setup') {
            playChime('click');
            dispatchAction({ type: 'TOGGLE_PLAY_PAUSE' });
        }
    }
});

// --- Debug Commands ---
debugToggle.addEventListener('click', () => {
    debugPanel.classList.toggle('hidden');
});

debugSpeed10x.addEventListener('click', () => {
    alert("Debug speed multiplier is disabled in shared mode. Use skip/finish buttons below for verification.");
});

debugSpeed100x.addEventListener('click', () => {
    alert("Debug speed multiplier is disabled in shared mode. Use skip/finish buttons below for verification.");
});

debugSkipMin.addEventListener('click', () => {
    dispatchAction({ type: 'SKIP_MIN' });
});

debugFinishPhase.addEventListener('click', () => {
    dispatchAction({ type: 'FINISH_PHASE' });
});

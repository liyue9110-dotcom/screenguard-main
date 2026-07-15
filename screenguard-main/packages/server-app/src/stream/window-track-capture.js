const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { getModuleLogger } = require('../utils/logger');

const logger = getModuleLogger('window-track-capture');

const TRACK_SCRIPT_PATH = path.resolve(__dirname, '../../scripts/capture-window-track.ps1');

function resolveTrackScript() {
  if (fs.existsSync(TRACK_SCRIPT_PATH)) return TRACK_SCRIPT_PATH;
  if (process.resourcesPath) {
    const candidate = path.join(process.resourcesPath, 'scripts', 'capture-window-track.ps1');
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

class WindowTrackCapture {
  constructor({ targetTitle, fps = 15, width = 1280, height = 720, onRectChange }) {
    this.targetTitle = targetTitle;
    this.fps = fps;
    this.width = width;
    this.height = height;
    this.onRectChange = onRectChange;
    this.child = null;
    this.currentRect = null;
    this.stderrBuffer = '';
    this.stopped = false;
  }

  start() {
    const scriptPath = resolveTrackScript();
    if (!scriptPath) {
      throw new Error('capture-window-track.ps1 not found');
    }

    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-Title', this.targetTitle,
      '-Fps', String(this.fps),
      '-Width', String(this.width),
      '-Height', String(this.height)
    ];

    logger.info('Starting window track capture', {
      targetTitle: this.targetTitle,
      fps: this.fps,
      scriptPath
    });

    this.child = spawn('powershell.exe', args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });

    this.child.stdout.on('data', (chunk) => {
      // stdout contains raw BGRA frames with headers
      // These are piped to FFmpeg directly
    });

    this.child.stderr.on('data', (buf) => {
      this.stderrBuffer += buf.toString();
      const lines = this.stderrBuffer.split(/[\r\n]+/);
      this.stderrBuffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;

        logger.streamEvent('track-stderr', { line: trimmed.slice(0, 400) });

        // Detect rect_change events
        const rectMatch = /\[track\]\s*rect_change\s+x=(-?\d+)\s+y=(-?\d+)\s+w=(\d+)\s+h=(\d+)/i.exec(trimmed);
        if (rectMatch) {
          const newRect = {
            x: parseInt(rectMatch[1], 10),
            y: parseInt(rectMatch[2], 10),
            width: parseInt(rectMatch[3], 10),
            height: parseInt(rectMatch[4], 10)
          };

          const hasChanged = !this.currentRect ||
            this.currentRect.x !== newRect.x ||
            this.currentRect.y !== newRect.y ||
            this.currentRect.width !== newRect.width ||
            this.currentRect.height !== newRect.height;

          if (hasChanged) {
            logger.info('Window position changed', {
              old: this.currentRect,
              new: newRect,
              targetTitle: this.targetTitle
            });
            this.currentRect = newRect;
            if (typeof this.onRectChange === 'function') {
              this.onRectChange(newRect);
            }
          }
        }
      }
    });

    this.child.on('error', (error) => {
      logger.error('Window track capture process failed', { error: error.message });
    });

    this.child.on('exit', (code, signal) => {
      logger.streamEvent('track-exit', { code, signal });
      this.child = null;
    });

    return this.child;
  }

  getStdout() {
    return this.child ? this.child.stdout : null;
  }

  getCurrentRect() {
    return this.currentRect;
  }

  stop() {
    this.stopped = true;
    if (this.child) {
      try { this.child.kill('SIGTERM'); } catch (_) {}
      this.child = null;
    }
  }
}

module.exports = WindowTrackCapture;

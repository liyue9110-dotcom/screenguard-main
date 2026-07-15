const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { getModuleLogger } = require('../utils/logger');

const logger = getModuleLogger('recording-service');

let instanceCounter = 0;

class RecordingService {
  constructor(baseDir) {
    this.baseDir = baseDir || path.join(process.env.SG_DATA_DIR || './recordings');
    this.currentRecording = null;
    this.recordingSessions = [];
    instanceCounter += 1;
    this.instanceId = instanceCounter;
  }

  getRecordingDir() {
    const today = new Date().toISOString().slice(0, 10);
    const dir = path.join(this.baseDir, today);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  }

  generateFileName() {
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    return path.join(this.getRecordingDir(), `screenguard-${ts}.mp4`);
  }

  getRecordingArgs({ format = 'mp4', segmentTime = 600, maxFiles = 0 } = {}) {
    const fileName = this.generateFileName();
    this.currentRecording = {
      path: fileName,
      startedAt: new Date().toISOString(),
      format,
      segmentTime
    };

    if (segmentTime > 0) {
      const segName = fileName.replace(/\.\w+$/, '_%03d' + (format ? '.' + format : ''));
      return [
        '-f', 'segment',
        '-segment_time', String(segmentTime),
        '-segment_format', format,
        '-reset_timestamps', '1',
        segName
      ];
    }

    return [
      '-f', format,
      '-movflags', '+faststart',
      fileName
    ];
  }

  stopRecording() {
    const rec = this.currentRecording;
    if (rec) {
      this.recordingSessions.push({
        ...rec,
        stoppedAt: new Date().toISOString()
      });
      this.currentRecording = null;
      logger.info('Recording stopped', { path: rec.path });
    }
    return rec;
  }

  getSegmentFiles(dir = null) {
    const searchDir = dir || this.getRecordingDir();
    try {
      return fs.readdirSync(searchDir)
        .filter(f => /\.(mp4|mkv|flv|ts)$/i.test(f))
        .map(f => ({
          name: f,
          path: path.join(searchDir, f),
          size: (() => { try { return fs.statSync(path.join(searchDir, f)).size; } catch (_) { return 0; } })(),
          mtime: (() => { try { return fs.statSync(path.join(searchDir, f)).mtime; } catch (_) { return null; } })()
        }))
        .sort((a, b) => {
          if (!a.mtime || !b.mtime) return 0;
          return b.mtime - a.mtime;
        });
    } catch (_) {
      return [];
    }
  }

  cleanupOldRecordings(maxAgeDays = 30) {
    const cutoff = Date.now() - (maxAgeDays * 24 * 60 * 60 * 1000);
    let cleaned = 0;

    try {
      const dirs = fs.readdirSync(this.baseDir);
      for (const dir of dirs) {
        const fullPath = path.join(this.baseDir, dir);
        const stat = (() => { try { return fs.statSync(fullPath); } catch (_) { return null; } })();
        if (!stat || !stat.isDirectory()) continue;

        const files = fs.readdirSync(fullPath);
        for (const file of files) {
          const filePath = path.join(fullPath, file);
          const fileStat = (() => { try { return fs.statSync(filePath); } catch (_) { return null; } })();
          if (fileStat && fileStat.mtimeMs < cutoff) {
            try { fs.unlinkSync(filePath); cleaned += 1; } catch (_) {}
          }
        }

        const remaining = fs.readdirSync(fullPath).filter(f => !f.startsWith('.'));
        if (remaining.length === 0) {
          try { fs.rmdirSync(fullPath); } catch (_) {}
        }
      }
    } catch (_) {
      logger.warn('Recording cleanup encountered error', { error: String(_) });
    }

    if (cleaned > 0) {
      logger.info(`Cleaned up ${cleaned} old recording files (older than ${maxAgeDays} days)`);
    }
    return cleaned;
  }

  getDiskUsage() {
    try {
      let totalSize = 0;
      const dirs = fs.readdirSync(this.baseDir);
      for (const dir of dirs) {
        const fullPath = path.join(this.baseDir, dir);
        const files = (() => { try { return fs.readdirSync(fullPath); } catch (_) { return []; } })();
        for (const file of files) {
          try { totalSize += fs.statSync(path.join(fullPath, file)).size; } catch (_) {}
        }
      }
      return totalSize;
    } catch (_) {
      return 0;
    }
  }

  getStatus() {
    return {
      isRecording: !!this.currentRecording,
      currentFile: this.currentRecording?.path || null,
      startedAt: this.currentRecording?.startedAt || null,
      sessions: this.recordingSessions.slice(-10),
      baseDir: this.baseDir,
      diskUsageBytes: this.getDiskUsage()
    };
  }
}

module.exports = RecordingService;

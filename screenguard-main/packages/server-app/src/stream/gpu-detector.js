const { spawnSync } = require('child_process');

const GPU_TYPES = {
  NVIDIA: 'nvidia',
  AMD: 'amd',
  INTEL: 'intel',
  NONE: 'none'
};

const ENCODER_MAP = {
  [GPU_TYPES.NVIDIA]: { h264: 'h264_nvenc', hevc: 'hevc_nvenc' },
  // Some customer AMD drivers expose AMF but cannot keep the encoder and
  // Windows Graphics Capture device stable in the same process.  In that
  // situation FFmpeg either exits before the first frame or WGC reports
  // DXGI_ERROR_DEVICE_REMOVED.  720p/15fps is inexpensive enough for the CPU,
  // so auto mode favours the deterministic software encoder on AMD hosts.
  // An explicitly configured h264_amf encoder is still supported below.
  [GPU_TYPES.AMD]: { h264: 'libx264', hevc: 'libx265' },
  [GPU_TYPES.INTEL]: { h264: 'h264_qsv', hevc: 'hevc_qsv' },
  [GPU_TYPES.NONE]: { h264: 'libx264', hevc: 'libx265' }
};

const PRESET_MAP = {
  h264_nvenc: { preset: 'll', rc: 'vbr' },
  h264_amf: { usage: 'lowlatency', quality: 'speed', rc: 'vbr_latency' },
  h264_qsv: { preset: 'veryfast', look_ahead: '0' },
  libx264: { preset: 'faster', tune: 'zerolatency' }
};

const HWACCEL_MAP = {
  [GPU_TYPES.NVIDIA]: ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda'],
  [GPU_TYPES.AMD]: ['-hwaccel', 'd3d11va', '-hwaccel_output_format', 'd3d11'],
  [GPU_TYPES.INTEL]: ['-hwaccel', 'qsv', '-hwaccel_output_format', 'qsv'],
  [GPU_TYPES.NONE]: []
};

function enumerateGpus() {
  if (process.platform !== 'win32') return [];

  const result = spawnSync('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
    'Get-CimInstance Win32_VideoController | ForEach-Object { ' +
    '  [pscustomobject]@{Name=$_.Name; VRAM=[int]($_.AdapterRAM/1MB); Driver=$_.DriverVersion} ' +
    '} | ConvertTo-Json -Compress'
  ], { encoding: 'utf8', windowsHide: true, timeout: 3000 });

  if (result.status !== 0 || !result.stdout) return [];

  try {
    const parsed = JSON.parse(result.stdout.trim());
    return (Array.isArray(parsed) ? parsed : [parsed]).map(g => ({
      name: String(g.Name || ''),
      vramMB: Number(g.VRAM || 0),
      driver: String(g.Driver || ''),
      type: classifyGpuName(g.Name || '')
    }));
  } catch (_) {
    return [];
  }
}

function classifyGpuName(name) {
  const n = name.toLowerCase();
  if (n.includes('nvidia') || n.includes('geforce') || n.includes('quadro') || n.includes('tesla')) {
    return GPU_TYPES.NVIDIA;
  }
  if (n.includes('amd') || n.includes('radeon') || n.includes('firepro')) {
    return GPU_TYPES.AMD;
  }
  if (n.includes('intel') && (n.includes('arc') || n.includes('iris') || n.includes('uhd') || n.includes('hd graphics'))) {
    return GPU_TYPES.INTEL;
  }
  return GPU_TYPES.NONE;
}

function detectGpuType() {
  const gpus = enumerateGpus();

  // Filter functional GPUs (VRAM > 0)
  const functional = gpus.filter(g => g.vramMB > 0 && g.type !== GPU_TYPES.NONE);

  if (functional.length === 0) {
    // No functional GPU with VRAM → use software
    return GPU_TYPES.NONE;
  }

  if (functional.length === 1) {
    return functional[0].type;
  }

  // Multiple GPUs: prefer Intel iGPU (most reliable) over discrete
  const intelGpu = functional.find(g => g.type === GPU_TYPES.INTEL);
  if (intelGpu) return GPU_TYPES.INTEL;

  // Next prefer AMD over NVIDIA (fewer driver issues)
  const amdGpu = functional.find(g => g.type === GPU_TYPES.AMD);
  if (amdGpu) return GPU_TYPES.AMD;

  // NVIDIA last - most likely to have CUDA driver issues
  const nvidiaGpu = functional.find(g => g.type === GPU_TYPES.NVIDIA);
  if (nvidiaGpu) return GPU_TYPES.NVIDIA;

  return GPU_TYPES.NONE;
}

function getEncoderForCodec(gpuType, codec = 'h264') {
  return ENCODER_MAP[gpuType]?.[codec] || 'libx264';
}

function getEncoderPreset(encoder) {
  return PRESET_MAP[encoder] || {};
}

function getHwaccelArgs(gpuType) {
  return HWACCEL_MAP[gpuType] || [];
}

function buildEncoderArgs(encoder, fps, bitrate, width, height) {
  const args = ['-c:v', encoder];
  const preset = getEncoderPreset(encoder);

  switch (encoder) {
    case 'h264_nvenc':
      args.push(
        '-preset', preset.preset || 'll',
        '-rc', preset.rc || 'vbr',
        '-b:v', `${bitrate}k`,
        '-maxrate', `${Math.floor(bitrate * 1.2)}k`,
        '-bufsize', `${bitrate * 2}k`,
        '-g', String(fps * 2),
        '-keyint_min', String(fps),
        '-forced-idr', '1',
        '-spatial-aq', '1',
        '-pix_fmt', 'yuv420p',
        '-s', `${width}x${height}`
      );
      break;

    case 'h264_amf':
      args.push(
        '-usage', preset.usage || 'lowlatency',
        '-quality', preset.quality || 'speed',
        // The bundled FFmpeg AMF encoder accepts vbr_peak/vbr_latency, not
        // the generic value "vbr". Keep this valid for administrators who
        // explicitly opt into h264_amf instead of auto mode.
        '-rc', preset.rc || 'vbr_latency',
        '-b:v', `${bitrate}k`,
        '-maxrate', `${Math.floor(bitrate * 1.2)}k`,
        '-bufsize', `${bitrate * 2}k`,
        '-g', String(fps * 2),
        '-keyint_min', String(fps),
        '-pix_fmt', 'yuv420p',
        '-s', `${width}x${height}`
      );
      break;

    case 'h264_qsv':
      args.push(
        '-preset', preset.preset || 'veryfast',
        '-look_ahead', preset.look_ahead || '0',
        '-b:v', `${bitrate}k`,
        '-maxrate', `${Math.floor(bitrate * 1.2)}k`,
        '-bufsize', `${bitrate * 2}k`,
        '-g', String(fps * 2),
        '-keyint_min', String(fps),
        '-pix_fmt', 'yuv420p',
        '-s', `${width}x${height}`
      );
      break;

    case 'libx264':
    default:
      args.push(
        '-preset', preset.preset || 'faster',
        '-tune', preset.tune || 'zerolatency',
        '-b:v', `${bitrate}k`,
        '-maxrate', `${Math.floor(bitrate * 1.1)}k`,
        '-bufsize', `${bitrate * 2}k`,
        '-r', String(fps),
        '-g', String(fps * 2),
        '-sc_threshold', '0',
        '-force_key_frames', 'expr:gte(t,n_forced*1)',
        '-pix_fmt', 'yuv420p',
        '-s', `${width}x${height}`
      );
      break;
  }

  return args;
}

function buildOutputArgs(outputs, token) {
  const args = [];
  for (const output of outputs) {
    switch (output.type) {
      case 'rtmp':
        args.push('-f', 'flv', output.url);
        break;
      case 'srt':
        args.push('-f', 'mpegts', output.url);
        break;
      case 'file':
        args.push('-f', 'segment',
          '-segment_time', String(output.segmentTime || 600),
          '-segment_format', output.format || 'mp4',
          '-reset_timestamps', '1',
          output.path);
        break;
      case 'local':
        args.push('-f', 'flv',
          `rtmp://127.0.0.1:${output.port || 1935}/${output.channel || 'live/main'}?token=${encodeURIComponent(token || '')}`);
        break;
    }
  }
  return args;
}

function buildOverlayArgs(overlayConfig, width, height) {
  const args = [];
  if (!overlayConfig || !overlayConfig.enabled) return args;

  if (overlayConfig.watermarkImage) {
    args.push('-i', overlayConfig.watermarkImage);
    if (overlayConfig.useHwaccel) {
      args.push('-filter_complex',
        `[0:v]hwupload_cuda,scale_npp=${width}:${height}[bg];[1:v]hwupload_cuda,scale_npp=iw*0.1:ih*0.1[wm];[bg][wm]overlay_cuda=W-w-20:20[out]`
      );
    } else {
      args.push('-filter_complex',
        `[0:v][1:v]overlay=W-w-20:20:format=auto,drawtext=text='${overlayConfig.timestamp || '%{localtime}'}':` +
        `x=20:y=20:fontsize=18:fontcolor=white@0.8:box=1:boxcolor=black@0.4:boxborderw=6`
      );
    }
  } else if (overlayConfig.timestamp) {
    args.push('-vf',
      `drawtext=text='${overlayConfig.timestamp}':x=20:y=20:fontsize=18:fontcolor=white@0.8:` +
      `box=1:boxcolor=black@0.4:boxborderw=6`
    );
  }

  if (overlayConfig.title) {
    const titleFilter = `drawtext=text='${overlayConfig.title}':x=(w-text_w)/2:y=h-th-20:` +
      `fontsize=22:fontcolor=white@0.7:box=1:boxcolor=black@0.3:boxborderw=6`;
    args.push('-vf', titleFilter);
  }

  return args;
}

function detectFullGpuInfo() {
  const gpus = enumerateGpus();
  const gpuType = detectGpuType();
  const encoder = getEncoderForCodec(gpuType);
  const hwaccelArgs = getHwaccelArgs(gpuType);

  const descriptions = {
    [GPU_TYPES.NVIDIA]: 'NVIDIA NVENC',
    [GPU_TYPES.AMD]: 'AMD AMF',
    [GPU_TYPES.INTEL]: 'Intel QuickSync',
    [GPU_TYPES.NONE]: 'Software (libx264)'
  };

  return {
    type: gpuType,
    encoder,
    hwaccelArgs,
    hasHardwareEncoder: !['libx264', 'libx265'].includes(encoder),
    description: gpuType === GPU_TYPES.AMD && encoder === 'libx264'
      ? 'Software (libx264, AMD compatibility mode)'
      : (descriptions[gpuType] || 'Software (libx264)'),
    gpus: gpus.map(g => ({
      name: g.name,
      vramMB: g.vramMB,
      type: g.type,
      functional: g.vramMB > 0
    }))
  };
}

module.exports = {
  GPU_TYPES,
  ENCODER_MAP,
  PRESET_MAP,
  HWACCEL_MAP,
  detectGpuType,
  getEncoderForCodec,
  getEncoderPreset,
  getHwaccelArgs,
  buildEncoderArgs,
  buildOutputArgs,
  buildOverlayArgs,
  detectFullGpuInfo,
  enumerateGpus
};

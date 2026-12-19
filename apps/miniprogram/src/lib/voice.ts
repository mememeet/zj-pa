import { loadCloud } from "./load-cloud";

interface Recognition {
  onRecognize: (result: { result?: string }) => void;
  onStop: (result: { result?: string }) => void;
  onError: (hint?: string) => void;
  onProcessing?: () => void;
  cancel?: () => void;
  start(options: { duration: number; lang: string }): void;
  stop(): void;
}
export function recognition(): Recognition | undefined {
  if (
    typeof __SPEECH_FUNCTION__ !== "undefined" &&
    __SPEECH_FUNCTION__ &&
    typeof wx.getRecorderManager === "function"
  ) {
    return nativeRecognition(async (audio) => (await loadCloud()).transcribe(audio));
  }
  try {
    const plugin = requirePlugin("WechatSI") as { getRecordRecognitionManager(): Recognition };
    return plugin.getRecordRecognitionManager();
  } catch {
    return undefined;
  }
}

type Session = {
  transcribe: (audio: string) => Promise<string>;
  manager: Recognition;
  cancelled: boolean;
  stopping: boolean;
  started: boolean;
  recorder: WechatMiniprogram.RecorderManager;
};
let current: Session | undefined;
let recorder: WechatMiniprogram.RecorderManager | undefined;

function requestStop(s: Session) {
  if (s.started && !s.stopping) {
    s.stopping = true;
    try {
      s.recorder.stop();
    } catch {
      if (current === s) current = undefined;
      if (!s.cancelled) s.manager.onError("录音已中断，请重新说");
    }
  }
}
function setup() {
  if (recorder) return recorder;
  const device = wx.getRecorderManager();
  recorder = device;
  device.onStart(() => {
    const s = current;
    if (!s) return;
    s.started = true;
    if (s.cancelled || s.stopping) {
      s.stopping = false;
      requestStop(s);
    }
  });
  device.onInterruptionBegin(() => {
    const s = current;
    if (!s || s.cancelled) return;
    s.cancelled = true;
    requestStop(s);
    s.manager.onError("录音被打断，请重新说");
  });
  device.onError(() => {
    const s = current;
    current = undefined;
    if (s && !s.cancelled) s.manager.onError("无法录音，请检查麦克风权限");
  });
  device.onStop(async (result) => {
    const s = current;
    current = undefined;
    if (!s) return;
    const path = result.tempFilePath;
    const fs = wx.getFileSystemManager();
    try {
      if (s.cancelled) return;
      if (!path || result.duration < 300) {
        s.manager.onStop({ result: "" });
        return;
      }
      if (result.fileSize > 262500) {
        s.manager.onError("录音过长，请分段说");
        return;
      }
      s.manager.onProcessing?.();
      const encoded = fs.readFileSync(path, "base64");
      if (typeof encoded !== "string" || !encoded) throw Error("录音读取失败");
      const text = await s.transcribe(encoded);
      if (!s.cancelled) s.manager.onStop({ result: text });
    } catch (error) {
      if (!s.cancelled)
        s.manager.onError(
          error instanceof Error && /^语音|^暂时无法识别/.test(error.message)
            ? error.message
            : "语音识别失败，请重试",
        );
    } finally {
      if (path) fs.unlink({ filePath: path, fail: () => {} });
    }
  });
  return device;
}
export function nativeRecognition(send: (audio: string) => Promise<string>): Recognition {
  let session: Session | undefined;
  const manager: Recognition = {
    onRecognize() {},
    onStop() {},
    onError() {},
    start({ duration }) {
      if (current) {
        manager.onError("上一段录音正在结束，请稍后再试");
        return;
      }
      const device = setup();
      session = {
        transcribe: send,
        manager,
        cancelled: false,
        stopping: false,
        started: false,
        recorder: device,
      };
      current = session;
      try {
        device.start({
          duration: Math.min(duration, 30000),
          format: "mp3",
          sampleRate: 16000,
          numberOfChannels: 1,
          encodeBitRate: 48000,
        });
      } catch {
        current = undefined;
        manager.onError("无法启动录音，请检查麦克风权限");
      }
    },
    stop() {
      if (!session || current !== session) return;
      if (session.started) requestStop(session);
      else session.stopping = true;
    },
    cancel() {
      if (!session) return;
      session.cancelled = true;
      if (current === session) requestStop(session);
    },
  };
  return manager;
}

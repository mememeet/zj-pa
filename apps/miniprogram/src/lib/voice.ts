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
  startTimer?: ReturnType<typeof setTimeout>;
  recorder: WechatMiniprogram.RecorderManager;
};
let current: Session | undefined;
let recorder: WechatMiniprogram.RecorderManager | undefined;

function clearStartTimer(s?: Session) {
  if (s?.startTimer) {
    clearTimeout(s.startTimer);
    s.startTimer = undefined;
  }
}

function requestStop(s: Session) {
  clearStartTimer(s);
  if (s.started && !s.stopping) {
    s.stopping = true;
    try {
      s.recorder.stop();
    } catch {
      if (current === s) current = undefined;
      if (!s.cancelled) s.manager.onError("录音已中断，请重新说");
    }
  } else if (!s.started) {
    // If WeChat's permission prompt or an early cancel aborted before onStart,
    // release `current` immediately so subsequent taps never deadlock.
    if (current === s) current = undefined;
    try {
      s.recorder.stop();
    } catch {
      /* Recorder had not entered active state yet. */
    }
  }
}

function requestRecordPermission(onReady: (granted: boolean, deniedPermanently?: boolean) => void) {
  if (typeof wx.getSetting !== "function" || typeof wx.authorize !== "function") {
    onReady(true);
    return;
  }
  wx.getSetting({
    success: (res) => {
      const granted = res.authSetting?.["scope.record"];
      if (granted === true) {
        onReady(true);
        return;
      }
      if (granted === false) {
        if (typeof wx.showModal !== "function" || typeof wx.openSetting !== "function") {
          onReady(false, true);
          return;
        }
        wx.showModal({
          title: "需要麦克风权限",
          content: "开启麦克风权限后即可直接语音输入，是否前往设置开启？",
          confirmText: "去开启",
          cancelText: "暂不",
          success: (modal) => {
            if (!modal.confirm) {
              onReady(false, true);
              return;
            }
            wx.openSetting({
              success: (setting) => onReady(Boolean(setting.authSetting?.["scope.record"]), true),
              fail: () => onReady(false, true),
            });
          },
          fail: () => onReady(false, true),
        });
        return;
      }
      wx.authorize({
        scope: "scope.record",
        success: () => onReady(true),
        fail: () => onReady(false, false),
      });
    },
    fail: () => onReady(true),
  });
}

function setup() {
  if (recorder) return recorder;
  const device = wx.getRecorderManager();
  recorder = device;
  device.onStart(() => {
    const s = current;
    if (!s) return;
    clearStartTimer(s);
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
    clearStartTimer(s);
    current = undefined;
    if (s && !s.cancelled) s.manager.onError("无法录音，请检查麦克风权限");
  });
  device.onStop(async (result) => {
    const s = current;
    clearStartTimer(s);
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
        if (!current.started) {
          clearStartTimer(current);
          current = undefined;
        } else {
          manager.onError("上一段录音正在结束，请稍后再试");
          return;
        }
      }
      const device = setup();
      const nextSession: Session = {
        transcribe: send,
        manager,
        cancelled: false,
        stopping: false,
        started: false,
        recorder: device,
      };
      session = nextSession;
      current = nextSession;
      requestRecordPermission((granted, deniedPermanently) => {
        if (current !== nextSession || nextSession.cancelled) {
          if (current === nextSession) current = undefined;
          return;
        }
        if (!granted) {
          current = undefined;
          manager.onError(
            deniedPermanently ? "未开启麦克风权限，请在设置中允许后重试" : "已取消麦克风授权",
          );
          return;
        }
        if (typeof setTimeout === "function") {
          nextSession.startTimer = setTimeout(() => {
            if (current === nextSession && !nextSession.started) {
              current = undefined;
              if (!nextSession.cancelled) manager.onError("录音启动超时，请点击麦克风重试");
            }
          }, 3000);
        }
        try {
          device.start({
            duration: Math.min(duration, 30000),
            format: "mp3",
            sampleRate: 16000,
            numberOfChannels: 1,
            encodeBitRate: 48000,
          });
        } catch {
          clearStartTimer(nextSession);
          current = undefined;
          manager.onError("无法启动录音，请检查麦克风权限");
        }
      });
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

type Receipt = { data?: unknown; error?: { message: string } };
export const replyTimeout = 180000;

// JSON is ASCII escaped. Join a long data line only once, when its newline arrives.
export function replyReader(show: (text: string) => void) {
  const partial: string[] = [];
  const lines: string[] = [];
  let result: Receipt | undefined;
  return {
    push(data: ArrayBuffer) {
      if (result) return;
      const bytes = new Uint8Array(data);
      for (let i = 0; i < bytes.length; i += 8192) {
        const parts = String.fromCharCode(...bytes.subarray(i, i + 8192)).split("\n");
        for (let j = 0; j < parts.length; j++) {
          partial.push(parts[j]);
          if (j === parts.length - 1) break;
          const line = partial.join("").replace(/\r$/, "");
          partial.length = 0;
          if (line) {
            lines.push(line);
            continue;
          }
          const [event, content] = lines;
          lines.length = 0;
          if (!content?.startsWith("data: ")) continue;
          const value = JSON.parse(content.slice(6));
          if (event === "event: reply" && typeof value === "string") show(value);
          if (
            event === "event: done" &&
            value &&
            typeof value === "object" &&
            (value.data != null || typeof value.error?.message === "string")
          ) {
            result = value;
            return;
          }
        }
      }
    },
    receipt() {
      return result;
    },
  };
}
export function streamSend(
  url: string,
  accessToken: string,
  data: Record<string, unknown>,
  show: (text: string) => void,
) {
  return new Promise<{ result: Receipt }>((resolve, reject) => {
    let closed = false,
      chunked = false;
    const reader = replyReader(show);
    const failed = () => {
      if (closed) return;
      closed = true;
      reject(Error("回复连接已中断"));
    };
    const accept = (result = reader.receipt()) => {
      if (!closed && result) {
        closed = true;
        resolve({ result });
      }
    };
    const task = wx.request({
      url,
      method: "POST",
      data,
      header: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "text/event-stream",
        "Content-Type": "application/json",
      },
      enableChunked: true,
      timeout: replyTimeout,
      responseType: "arraybuffer",
      success(response) {
        if (closed) return;
        try {
          if (response.statusCode === 200 && response.data instanceof ArrayBuffer) {
            // Some clients return the full body again, others just the remaining bytes.
            if (chunked && response.data.byteLength) {
              const buffered = replyReader(() => {});
              buffered.push(response.data);
              if (buffered.receipt()) return accept(buffered.receipt());
            }
            reader.push(response.data);
          }
          accept();
        } catch {
          failed();
        }
        if (!closed) failed();
      },
      fail: failed,
    });
    task.onChunkReceived(({ data }) => {
      if (closed) return;
      chunked = true;
      try {
        reader.push(data);
        accept();
      } catch {
        failed();
      }
    });
  });
}

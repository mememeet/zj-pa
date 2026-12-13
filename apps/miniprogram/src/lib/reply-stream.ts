type Receipt = { data?: unknown; error?: { message: string } };

// The server sends ASCII JSON escapes. Keep partial frames until the next blank line.
export function replyReader(show: (text: string) => void) {
  let buffer = "",
    result: Receipt | undefined;
  return {
    push(data: ArrayBuffer) {
      if (result) return;
      const bytes = new Uint8Array(data);
      for (let i = 0; i < bytes.length; i += 8192)
        buffer += String.fromCharCode(...bytes.subarray(i, i + 8192));
      let end = buffer.indexOf("\n\n");
      while (end >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const marker = frame.indexOf("\ndata: ");
        if (marker !== -1) {
          const event = frame.slice(0, marker);
          const value = JSON.parse(frame.slice(marker + 7));
          if (event === "event: reply" && typeof value === "string") show(value);
          if (
            event === "event: done" &&
            value &&
            typeof value === "object" &&
            ("data" in value || "error" in value)
          ) {
            result = value;
            return;
          }
        }
        end = buffer.indexOf("\n\n");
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
    let closed = false;
    const reader = replyReader(show);
    const failed = () => {
      if (closed) return;
      closed = true;
      reject(Error("回复连接已中断"));
    };
    const accept = () => {
      const result = reader.receipt();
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
      timeout: 180000,
      responseType: "arraybuffer",
      success(response) {
        if (closed) return;
        try {
          if (response.statusCode === 200 && response.data instanceof ArrayBuffer)
            reader.push(response.data);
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
      try {
        reader.push(data);
        accept();
      } catch {
        failed();
      }
    });
  });
}

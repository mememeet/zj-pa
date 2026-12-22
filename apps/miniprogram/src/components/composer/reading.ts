type Message = { id: string; kind: string };

// A bounded history may drop a message at the head as a new one arrives.
export function replyAnchor(messages: Message[], previous?: Message[]) {
  const tail = previous?.[previous.length - 1];
  const start = tail ? messages.findIndex((m) => m.id === tail.id) + 1 : 0;
  const added = messages.slice(start);
  const latestUser = !start ? added.map((m) => m.kind).lastIndexOf("user") : -1;
  const target =
    added.find((m, i) => i > latestUser && m.kind === "assistant") ||
    added[Math.max(latestUser, 0)];
  return target ? `message-${target.id}` : "";
}

export const reading = {
  scroll(e: WechatMiniprogram.ScrollViewScroll) {
    const { scrollTop, scrollHeight } = e.detail;
    // The preview may have a whole deck of older cards below it. Its own
    // programmatic scroll does not mean that the reader left this turn.
    const following = this.data.busy && this.data.outgoing && this._nearBottom !== false;
    if (!this._viewportHeight) this._nearBottom = false;
    else if (!following) this._nearBottom = scrollHeight - scrollTop - this._viewportHeight < 24;
    this._scrollTop = scrollTop;
    if (this._nearBottom && this.data.unreadAnchor) this.setData({ unreadAnchor: "" });
  },
  readHistory() {
    // Invalidate measurements that were started before the user's gesture.
    if (this._aim?.incoming && !this.data.unreadAnchor)
      this.setData({ unreadAnchor: this._aim.anchor });
    this._aim = undefined;
    this._nearBottom = false;
  },
  atBottom() {
    this._nearBottom = true;
    if (this.data.unreadAnchor) this.setData({ unreadAnchor: "" });
  },
  showLatest() {
    const anchor = this.data.unreadAnchor;
    this.atBottom();
    this.reveal(anchor);
  },
  reveal(anchor: string, incoming = false) {
    if (!anchor || this.data.returning) return;
    if (this._nearBottom === false) {
      if (incoming && !this.data.unreadAnchor) this.setData({ unreadAnchor: anchor });
      return;
    }
    const aim = { anchor, incoming, id: this.data.id };
    this._aim = aim;
    if (this._visible === false) return;
    this.setData({ scrollInto: "" });
    wx.nextTick(() => {
      const current = () =>
        this._alive && this._visible !== false && aim === this._aim && aim.id === this.data.id;
      if (!current()) return;
      if (!this.createSelectorQuery) {
        this._aim = undefined;
        return this.setData({ scrollInto: anchor });
      }
      const query = this.createSelectorQuery();
      query.select("#conversation").boundingClientRect();
      query.select(`#${anchor}`).boundingClientRect();
      query.select("#thread-bottom").boundingClientRect();
      query.exec(([viewport, start, end]: WechatMiniprogram.BoundingClientRectCallbackResult[]) => {
        if (!current()) return;
        this._viewportHeight = viewport?.height;
        // Include trailing actions. Scrolling to the bottom must not hide the conclusion.
        const fits = viewport && start && end && end.bottom - start.top <= viewport.height;
        this.setData({ scrollInto: fits ? "thread-bottom" : anchor });
        this._aim = undefined;
      });
    });
  },
  resumeReading() {
    this._visible = true;
    if (this._aim && this._aim.id === this.data.id)
      this.reveal(this._aim.anchor, this._aim.incoming);
  },
};

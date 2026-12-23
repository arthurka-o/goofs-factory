import { waitFor } from "./util.mjs";

export class WsClient {
  constructor(url) {
    this.url = url;
    this.messages = [];
    this.waiters = [];
    this.closed = false;
    this.closeInfo = null;
  }

  static async connect(url, timeout = 5000) {
    if (typeof globalThis.WebSocket !== "function") throw new Error("WebSocket is not available in this Node");
    const client = new WsClient(url);
    await new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.binaryType = "arraybuffer";
      client.socket = socket;
      const timer = setTimeout(() => reject(new Error("websocket open timeout " + url)), timeout);
      socket.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("websocket connection failed " + url));
      });
      socket.addEventListener("message", (event) => {
        let value = event.data;
        if (value instanceof ArrayBuffer) {
          value = { __binary: true, bytes: Buffer.from(value) };
        } else if (ArrayBuffer.isView(value)) {
          value = { __binary: true, bytes: Buffer.from(value.buffer, value.byteOffset, value.byteLength) };
        } else if (typeof value === "string") {
          try { value = JSON.parse(value); } catch {}
        }
        client.push(value);
      });
      socket.addEventListener("close", (event) => {
        client.closed = true;
        client.closeInfo = event;
        for (const waiter of client.waiters.splice(0)) {
          clearTimeout(waiter.timer);
          waiter.reject(new Error("websocket closed while waiting: " + url));
        }
      });
    });
    return client;
  }

  push(value) {
    for (let index = 0; index < this.waiters.length; index += 1) {
      const waiter = this.waiters[index];
      if (!waiter.predicate(value)) continue;
      this.waiters.splice(index, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(value);
      return;
    }
    this.messages.push(value);
  }

  send(value) {
    if (!this.socket || this.socket.readyState !== 1) throw new Error("websocket is not open");
    this.socket.send(typeof value === "string" ? value : JSON.stringify(value));
  }

  next(predicate = () => true, timeout = 5000, label = "ws message") {
    const index = this.messages.findIndex(predicate);
    if (index >= 0) {
      const [value] = this.messages.splice(index, 1);
      return Promise.resolve(value);
    }
    if (this.closed) return Promise.reject(new Error("websocket is closed; waiting for " + label));
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const position = this.waiters.indexOf(waiter);
        if (position >= 0) this.waiters.splice(position, 1);
        reject(new Error("timed out waiting for " + label));
      }, timeout);
      this.waiters.push(waiter);
    });
  }

  async waitClosed(timeout = 5000) {
    await waitFor(() => this.closed, { timeout, label: "websocket close" });
    return this.closeInfo;
  }

  close() {
    if (this.socket && (this.socket.readyState === 0 || this.socket.readyState === 1)) this.socket.close();
  }
}

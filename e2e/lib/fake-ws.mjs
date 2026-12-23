import { createHash } from "node:crypto";
import { createServer } from "node:http";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeFrame(opcode, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8");
  let header;
  if (body.length < 126) {
    header = Buffer.from([0x80 | opcode, body.length]);
  } else if (body.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(body.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(body.length), 2);
  }
  return Buffer.concat([header, body]);
}

export async function startFakeWsServer(onConnection, listenPort = 0) {
  const clients = new Set();
  const server = createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1").update(key + GUID).digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      "Sec-WebSocket-Accept: " + accept + "\r\n\r\n",
    );
    let buffer = Buffer.alloc(0);
    let closed = false;
    const client = {
      url: req.url || "/",
      headers: req.headers,
      onMessage: null,
      onClose: null,
      send(value) {
        if (closed) return;
        const text = typeof value === "string" ? value : JSON.stringify(value);
        socket.write(encodeFrame(1, text));
      },
      close(code = 1000, reason = "") {
        if (closed) return;
        closed = true;
        const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
        payload.writeUInt16BE(code, 0);
        payload.write(reason, 2);
        socket.write(encodeFrame(8, payload));
        socket.end();
        clients.delete(client);
        client.onClose?.();
      },
    };
    clients.add(client);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (buffer.length < 2) return;
        const opcode = buffer[0] & 0x0f;
        const masked = (buffer[1] & 0x80) !== 0;
        let length = buffer[1] & 0x7f;
        let offset = 2;
        if (length === 126) {
          if (buffer.length < 4) return;
          length = buffer.readUInt16BE(2);
          offset = 4;
        } else if (length === 127) {
          if (buffer.length < 10) return;
          length = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }
        const maskOffset = offset;
        if (masked) offset += 4;
        if (buffer.length < offset + length) return;
        let payload = buffer.subarray(offset, offset + length);
        if (masked) {
          const mask = buffer.subarray(maskOffset, maskOffset + 4);
          payload = Buffer.from(payload);
          for (let index = 0; index < payload.length; index += 1) {
            payload[index] ^= mask[index % 4];
          }
        }
        buffer = buffer.subarray(offset + length);
        if (opcode === 1) {
          let value = payload.toString("utf8");
          try { value = JSON.parse(value); } catch {}
          client.onMessage?.(value);
        } else if (opcode === 8) {
          client.close(1000, "");
          return;
        } else if (opcode === 9) {
          socket.write(encodeFrame(10, payload));
        }
      }
    });
    socket.on("close", () => {
      closed = true;
      clients.delete(client);
      client.onClose?.();
    });
    socket.on("error", () => {
      closed = true;
      clients.delete(client);
    });
    onConnection?.(client);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(listenPort, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  return {
    port,
    url: "ws://127.0.0.1:" + port,
    clients,
    async close() {
      for (const client of [...clients]) client.close(1000, "");
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

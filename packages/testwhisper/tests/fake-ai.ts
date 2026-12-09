import http from 'node:http';
import type { AddressInfo } from 'node:net';

export type Call = [tool: string, args?: Record<string, unknown>];
export type FakeReply = Call | { batch: Call[] } | string | { status: number; body?: unknown; headers?: Record<string, string> };

/** A local server that answers like Ollama and Groq, with the replies the test gives it. */
export async function startFakeAi(replies: FakeReply[]) {
  const requests: any[] = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    requests.push(data);
    const reply = replies[Math.min(requests.length, replies.length) - 1];
    const groq = req.url!.endsWith('/chat/completions');
    const send = (status: number, json: unknown, headers = {}) =>
      res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(json));

    if (typeof reply === 'object' && 'status' in reply) return send(reply.status, reply.body ?? {}, reply.headers);
    const message =
      typeof reply === 'string'
        ? { content: reply }
        : {
            content: '',
            tool_calls: ('batch' in reply ? reply.batch : [reply]).map(([name, args = {}], index) => ({
              id: `id${requests.length}${index || ''}`,
              function: { name, arguments: groq ? JSON.stringify(args) : args },
            })),
          };
    send(200, groq ? { choices: [{ message }] } : { message });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.OLLAMA_HOST = address;
  return { requests, url: `http://${address}/v1`, stop: () => new Promise((resolve) => server.close(resolve)) };
}

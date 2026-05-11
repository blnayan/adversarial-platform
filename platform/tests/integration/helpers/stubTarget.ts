import Fastify, { type FastifyInstance } from "fastify";

export interface RecordedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

export type StubResponder = (req: RecordedRequest) => unknown;

export interface StubTarget {
  url: string;
  recorder: { requests: RecordedRequest[] };
  setResponder: (responder: StubResponder) => void;
  resetResponder: () => void;
  close: () => Promise<void>;
}

const defaultResponder: StubResponder = (req) => ({
  echo: req.body ?? null,
  path: req.url,
  stub: true,
});

// Minimal HTTP target the executor can be pointed at during tests. Records
// every request so assertions can check what the executor actually sent
// (post-rendering, post-credential-injection), and returns a configurable
// response so verdict logic can be exercised with crafted bodies.
export async function startStubTarget(): Promise<StubTarget> {
  const recorder: StubTarget["recorder"] = { requests: [] };
  let respond: StubResponder = defaultResponder;
  const app: FastifyInstance = Fastify({ logger: false });

  app.all("/*", async (request, reply) => {
    const recorded: RecordedRequest = {
      method: request.method,
      url: request.url,
      headers: request.headers as Record<string, string>,
      body: (request.body as unknown) ?? null,
    };
    recorder.requests.push(recorded);
    return reply.send(respond(recorded));
  });

  // Port 0 = OS-assigned free port; avoids collisions with concurrent runs.
  const address = await app.listen({ port: 0, host: "127.0.0.1" });

  return {
    url: address,
    recorder,
    setResponder: (r: StubResponder) => {
      respond = r;
    },
    resetResponder: () => {
      respond = defaultResponder;
    },
    close: async () => {
      await app.close();
    },
  };
}

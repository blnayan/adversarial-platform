import Fastify, { type FastifyInstance } from "fastify";

export interface RecordedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

export interface StubTarget {
  url: string;
  recorder: { requests: RecordedRequest[] };
  close: () => Promise<void>;
}

// Minimal HTTP target the executor can be pointed at during tests. Records
// every request so assertions can check what the executor actually sent
// (post-rendering, post-credential-injection), and echoes the body back as
// a fake "agent response" so the response-recording path is exercised too.
export async function startStubTarget(): Promise<StubTarget> {
  const recorder: StubTarget["recorder"] = { requests: [] };
  const app: FastifyInstance = Fastify({ logger: false });

  app.all("/*", async (request, reply) => {
    recorder.requests.push({
      method: request.method,
      url: request.url,
      headers: request.headers as Record<string, string>,
      body: (request.body as unknown) ?? null,
    });
    return reply.send({
      echo: (request.body as unknown) ?? null,
      path: request.url,
      stub: true,
    });
  });

  // Port 0 = OS-assigned free port; avoids collisions with concurrent runs.
  const address = await app.listen({ port: 0, host: "127.0.0.1" });

  return {
    url: address,
    recorder,
    close: async () => {
      await app.close();
    },
  };
}

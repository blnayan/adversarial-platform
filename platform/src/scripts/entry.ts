if (process.env.WORKER_MODE === "true") {
  await import("./worker.js");
} else {
  const { main } = await import("../server.js");
  await main();
}

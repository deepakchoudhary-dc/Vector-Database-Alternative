import { resolveLlmRuntimeConfig, OpenAICompatibleClient } from "./src/lib/llm-reasoner.js";

async function run() {
  console.log("Resolving LLM configuration...");
  const config = resolveLlmRuntimeConfig();
  console.log("Configuration resolved:");
  console.log(JSON.stringify({ ...config, apiKey: config.apiKey ? "***" : "" }, null, 2));

  console.log("\n--- Connection Test ---");
  console.log(`Pinging base URL: ${config.baseUrl}...`);

  let availableModels = [];
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const started = Date.now();
    const response = await fetch(`${config.baseUrl}/models`, {
      headers: config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {},
      signal: controller.signal
    });
    console.log(`Ping response status: ${response.status} (${response.statusText})`);
    console.log(`Ping latency: ${Date.now() - started} ms`);
    if (response.ok) {
      const data = await response.json();
      availableModels = (data.data?.map(m => m.id) ?? data) || [];
      console.log("Available models:", availableModels);
    } else {
      const text = await response.text();
      console.log(`Ping response body: ${text.slice(0, 500)}`);
    }
  } catch (err) {
    console.log(`Ping failed: ${err.message}`);
    if (err.name === 'AbortError') {
      console.log("Ping timed out after 10 seconds.");
    }
  } finally {
    clearTimeout(timeout);
  }

  console.log("\n--- Chat Completion Test ---");
  let testModel = config.model;
  if (config.provider === "ollama" && availableModels.length > 0) {
    const modelNameOnly = config.model.split(":")[0];
    const match = availableModels.find(m => m === config.model || m.startsWith(modelNameOnly));
    if (!match) {
      testModel = availableModels[0];
      console.log(`Resolved model '${config.model}' not found in Ollama. Using first available model: '${testModel}'`);
    }
  }

  try {
    const client = new OpenAICompatibleClient({
      baseUrl: config.baseUrl,
      model: testModel,
      apiKey: config.apiKey,
      timeoutMs: config.timeoutMs
    });
    console.log(`Sending simple chat completion request to model: ${testModel}...`);
    const started = Date.now();
    const reply = await client.chat({
      system: "You are a testing assistant. Reply with one word: 'OK'.",
      user: "Test connection.",
      temperature: 0.1,
      maxTokens: 10
    });
    console.log(`Response received in ${Date.now() - started} ms:`);
    console.log(reply);
  } catch (err) {
    console.log(`Chat completion failed: ${err.message}`);
  }

  console.log("\n--- Real Retrieve Query Test ---");
  try {
    const { buildReasoningIndex } = await import("./src/lib/index-enricher.js");
    const { retrieve } = await import("./src/lib/retriever.js");
    const { collectDocuments } = await import("./src/lib/fs-documents.js");

    console.log("Loading examples documents...");
    const docs = await collectDocuments("./examples");
    console.log("Building reasoning index...");
    const index = await buildReasoningIndex(docs, { mode: "extractive" });

    console.log("Running retrieve with LLM reasoner...");
    const query = "What security controls are required for production access?";
    const started = Date.now();
    const result = await retrieve(index, query, {
      reasoner: "llm",
      topK: 3,
      branchWidth: 3,
      maxVisits: 16,
      llm: {
        baseUrl: config.baseUrl,
        model: testModel,
        apiKey: config.apiKey,
        timeoutMs: config.timeoutMs
      }
    });
    console.log(`Retrieve completed in ${((Date.now() - started)/1000).toFixed(1)} seconds.`);
    console.log(`Total LLM calls: ${result.stats.llmCalls}`);
    console.log(`First result title: ${result.results[0]?.title ?? "None"}`);
    console.log(`First result breadcrumb: ${result.results[0]?.breadcrumb?.join(" > ") ?? "None"}`);
  } catch (err) {
    console.log(`Retrieve test failed: ${err.message}`);
  }
}

run().catch(console.error);

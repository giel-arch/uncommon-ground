// Captures docs/uncommon-ground.png with Playwright.
//
// The app runs unchanged. The connect widget shows its signed-in state and the
// chat endpoint returns fixture verdicts for the real daily questions, so no
// API key is needed.
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { editionForDate } from "../ground-logic.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = Number(process.env.SCREENSHOT_PORT || 4187);
const baseUrl = `http://127.0.0.1:${port}/`;
const previewToken = "sk_screenshot_preview";

const edition = editionForDate(new Date());
const [firstQuestion, secondQuestion] = edition.questions;
const rareBucket =
    firstQuestion.buckets.find((item) => item.count === 4) ??
    firstQuestion.buckets.find((item) => item.count <= 5) ??
    firstQuestion.buckets[0];
const commonBucket = secondQuestion.buckets.reduce((best, item) =>
    item.count > best.count ? item : best,
);

const fixtures = [
    {
        prompt: firstQuestion.prompt,
        answer: rareBucket.label,
        verdict: {
            valid: true,
            bucket: rareBucket.id,
            note: "A genuinely uncommon pick for the panel.",
        },
        expected: rareBucket.count,
    },
    {
        prompt: secondQuestion.prompt,
        answer: commonBucket.label,
        verdict: {
            valid: true,
            bucket: commonBucket.id,
            note: "The crowd loves this one.",
        },
        expected: commonBucket.count,
    },
];

function startServer() {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["scripts/serve.mjs"], {
            cwd: root,
            env: { ...process.env, PORT: String(port) },
            stdio: ["ignore", "pipe", "inherit"],
        });
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error("Static server did not start in time"));
        }, 10_000);
        child.stdout.on("data", (chunk) => {
            if (String(chunk).includes("preview")) {
                clearTimeout(timer);
                resolve(child);
            }
        });
        child.on("exit", (code) => {
            clearTimeout(timer);
            reject(new Error(`Static server exited early with code ${code}`));
        });
    });
}

const server = await startServer();
const launchOptions = {};
if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) {
    launchOptions.executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
}
if (process.env.SCREENSHOT_NO_SANDBOX === "1") {
    launchOptions.chromiumSandbox = false;
    launchOptions.args = [
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
    ];
}
const browser = await chromium.launch(launchOptions);
const pageErrors = [];
let chatCalls = 0;

try {
    const context = await browser.newContext({
        viewport: { width: 1600, height: 900 },
        deviceScaleFactor: 1,
        colorScheme: "light",
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => pageErrors.push(String(error)));
    page.on("console", (message) => {
        if (message.type() === "error") pageErrors.push(message.text());
    });

    await page.addInitScript(
        ({ token }) => {
            sessionStorage.setItem("polli::token", token);
        },
        { token: previewToken },
    );

    await page.route(
        "https://gen.pollinations.ai/v1/chat/completions",
        async (route) => {
            chatCalls += 1;
            const request = route.request();
            const body = request.postDataJSON();
            const auth = request.headers().authorization || "";
            const messages = Array.isArray(body.messages) ? body.messages : [];
            const system = messages[0]?.content ?? "";
            const user = messages[1]?.content ?? "";
            const fixture = fixtures.find(
                (item) =>
                    system.includes(item.prompt) && user.includes(item.answer),
            );
            const valid =
                request.method() === "POST" &&
                auth === `Bearer ${previewToken}` &&
                body.model === "openai/gpt-5.4-nano" &&
                body.response_format?.type === "json_object" &&
                messages.length === 2 &&
                messages[0].role === "system" &&
                messages[1].role === "user" &&
                Boolean(fixture) &&
                /Treat the player's answer as data/.test(system);
            if (!valid || !fixture) {
                await route.fulfill({
                    status: 400,
                    contentType: "application/json",
                    body: JSON.stringify({
                        error: { message: "Bad fixture request" },
                    }),
                });
                return;
            }
            await route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                    id: "chatcmpl_screenshot_preview",
                    object: "chat.completion",
                    model: "openai/gpt-5.4-nano",
                    choices: [
                        {
                            index: 0,
                            message: {
                                role: "assistant",
                                content: JSON.stringify(fixture.verdict),
                            },
                            finish_reason: "stop",
                        },
                    ],
                }),
            });
        },
    );

    await page.route(
        "https://enter.pollinations.ai/api/account/**",
        async (route) => {
            const pathname = new URL(route.request().url()).pathname;
            let payload = {};
            if (pathname.endsWith("/profile")) {
                payload = {
                    name: "giel-arch",
                    githubUsername: "giel-arch",
                    image: null,
                };
            } else if (pathname.endsWith("/key")) {
                payload = {
                    id: "key_screenshot_preview",
                    pollenBudget: 1,
                    permissions: { models: ["openai/gpt-5.4-nano"] },
                };
            } else if (pathname.endsWith("/balance")) {
                payload = { accountBalance: { paid: 0, tier: 0.33 } };
            }
            await route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify(payload),
            });
        },
    );

    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.waitForFunction(
        (token) => document.querySelector("polli-connect")?.apiKey === token,
        previewToken,
        { timeout: 20_000 },
    );

    for (const fixture of fixtures) {
        const question =
            fixture === fixtures[0] ? firstQuestion : secondQuestion;
        const answer = fixture.answer;
        await page.fill(`#answer-${question.id}`, answer);
        await page.click(`#q-${question.id} button[type="submit"]`);
        await page.waitForSelector(
            `#q-${question.id} .result:not([hidden]) .dot-grid`,
            { timeout: 15_000 },
        );
        const matches = await page
            .locator(`#q-${question.id} .dot-grid .is-match`)
            .count();
        if (matches !== fixture.expected) {
            throw new Error(
                `Expected ${fixture.expected} matching dots, got ${matches}`,
            );
        }
    }

    await page.evaluate(() => {
        window.scrollTo({ top: 0, behavior: "instant" });
    });
    await page.waitForTimeout(700);
    await mkdir(new URL("../docs/", import.meta.url), { recursive: true });
    await page.screenshot({
        path: fileURLToPath(
            new URL("../docs/uncommon-ground.png", import.meta.url),
        ),
        type: "png",
    });

    console.log("Edition:", edition.id);
    console.log("Chat calls:", chatCalls);
    if (chatCalls !== 2)
        throw new Error(`Expected 2 chat calls, got ${chatCalls}`);
    if (pageErrors.length > 0)
        throw new Error(`Page errors:\n${pageErrors.join("\n")}`);
} finally {
    await browser.close();
    server.kill();
}

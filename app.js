import {
    buildMarkerPrompt,
    buildMarkerSystemPrompt,
    countFor,
    crowdLine,
    editionForDate,
    extractAssistantContent,
    formatCountdown,
    isLocked,
    looksLikePlainNotice,
    MAX_ANSWER_CHARS,
    MAX_ATTEMPTS,
    MODEL,
    msUntilNextEdition,
    PANEL_SIZE,
    panelFor,
    parseMarkerContent,
    questionState,
    scoreForCount,
    shareText,
    summarizeEdition,
    topBuckets,
    toUtcDateKey,
    validateAnswerInput,
} from "./ground-logic.js";

const API_URL = "https://gen.pollinations.ai/v1/chat/completions";
const REQUEST_TIMEOUT_MS = 45_000;
const STORAGE_PREFIX = "uncommon-ground:v1:";

class AppError extends Error {
    constructor(code, message) {
        super(message);
        this.name = "AppError";
        this.code = code;
    }
}

const dom = {};
let edition = null;
let storageKey = "";
let progress = {};
let apiKey = null;
const busy = new Set();
const cards = new Map();

function byId(id) {
    return document.getElementById(id);
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function escapeHtml(value) {
    return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
}

function cacheDom() {
    Object.assign(dom, {
        connectWrap: document.querySelector(".connect-wrap"),
        editionLabel: byId("edition-label"),
        editionNumber: byId("edition-number"),
        countdown: byId("countdown"),
        reloadBanner: byId("reload-banner"),
        reloadButton: byId("reload-button"),
        questions: byId("questions"),
        summary: byId("summary"),
        summaryBlurb: byId("summary-blurb"),
        summaryTotal: byId("summary-total"),
        summaryTier: byId("summary-tier"),
        summaryList: byId("summary-list"),
        shareButton: byId("share-button"),
        shareStatus: byId("share-status"),
        sharePreview: byId("share-preview"),
    });
}

function loadProgress() {
    try {
        const raw = localStorage.getItem(storageKey);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            progress = parsed;
        }
    } catch {
        progress = {};
    }
}

function saveProgress() {
    try {
        localStorage.setItem(storageKey, JSON.stringify(progress));
    } catch {
        // Storage can be unavailable in private browsing; the tab still works.
    }
}

function highlightConnect() {
    window.scrollTo({ top: 0, behavior: "smooth" });
    dom.connectWrap.classList.remove("pulse-attention");
    void dom.connectWrap.offsetWidth;
    dom.connectWrap.classList.add("pulse-attention");
    window.setTimeout(
        () => dom.connectWrap.classList.remove("pulse-attention"),
        1000,
    );
}

function setError(refs, message) {
    refs.error.hidden = !message;
    refs.error.textContent = message;
}

function renderHeader() {
    dom.editionLabel.textContent = edition.label;
    dom.editionNumber.textContent = `Day ${edition.dayNumber.toLocaleString("en-US")}`;
}

function buildCard(question, index) {
    const article = el("article", "question-card");
    article.id = `q-${question.id}`;
    article.innerHTML = `
        <div class="q-head">
            <span class="q-index">Question ${String(index + 1).padStart(2, "0")}</span>
            <span class="status-pill is-open" data-ref="status">Open</span>
        </div>
        <h2 class="question-prompt">${escapeHtml(question.prompt)}</h2>
        <form class="answer-form" novalidate>
            <label class="sr-only" for="answer-${escapeHtml(question.id)}">Your answer for: ${escapeHtml(question.prompt)}</label>
            <input
                id="answer-${escapeHtml(question.id)}"
                type="text"
                maxlength="${MAX_ANSWER_CHARS}"
                autocomplete="off"
                placeholder="Type one answer…"
            />
            <button type="submit" data-ref="submit">Mark answer</button>
        </form>
        <div class="q-error" data-ref="error" hidden></div>
        <div class="result" data-ref="result" hidden aria-live="polite"></div>
    `;
    const refs = {
        article,
        status: article.querySelector('[data-ref="status"]'),
        form: article.querySelector("form"),
        input: article.querySelector("input"),
        submit: article.querySelector('[data-ref="submit"]'),
        error: article.querySelector('[data-ref="error"]'),
        result: article.querySelector('[data-ref="result"]'),
    };
    refs.form.addEventListener("submit", (event) => {
        handleSubmit(event, question, refs);
    });
    refs.input.addEventListener("input", () => {
        if (!refs.error.hidden) setError(refs, "");
    });
    cards.set(question.id, refs);
    return article;
}

function renderQuestions() {
    dom.questions.replaceChildren(
        ...edition.questions.map((question, index) =>
            buildCard(question, index),
        ),
    );
    for (const question of edition.questions) {
        renderCardState(question);
    }
}

function renderResult(question, refs, result, answerText) {
    refs.result.replaceChildren();
    if (!result) {
        refs.result.hidden = true;
        return;
    }
    refs.result.hidden = false;
    refs.result.className = `result${result.valid ? "" : " is-invalid"}`;

    if (!result.valid) {
        const box = el("div", "invalid-box");
        const head = el("div", "result-head");
        head.append(el("span", "verdict-badge is-invalid", "Not quite"));
        const note = el(
            "p",
            "result-note",
            result.note || "That answer does not quite fit the question.",
        );
        note.classList.add("invalid-note");
        const state = questionState(progress, question.id);
        const attempts = state.attempts ?? 0;
        const left = Math.max(0, MAX_ATTEMPTS - attempts);
        const attemptsLine = el(
            "p",
            "attempts-line",
            left > 0
                ? `Attempt ${attempts} of ${MAX_ATTEMPTS} · Try a clearer single answer.`
                : "No tries left for this question.",
        );
        box.append(head, note, attemptsLine);
        refs.result.append(box);
        return;
    }

    const count = Number.isFinite(result.count)
        ? result.count
        : countFor(question, result.bucket);
    const points = Number.isFinite(result.points)
        ? result.points
        : scoreForCount(count);

    const head = el("div", "result-head");
    head.append(
        el("span", "verdict-badge", "Valid answer"),
        el("span", "points-badge", `${points} pts`),
    );

    const note = el("p", "result-note");
    note.append(
        el("span", "result-answer", `“${answerText}”`),
        document.createTextNode(
            ` — ${result.note || "A valid answer for today's panel."}`,
        ),
    );

    const panel = el("div", "panel");
    const panelHead = el("div", "panel-head");
    panelHead.append(
        el("span", "panel-title", "Today's panel"),
        el("span", "panel-count", `${count} / ${PANEL_SIZE} match`),
    );
    const dotGrid = el("div", "dot-grid");
    dotGrid.setAttribute("role", "img");
    dotGrid.setAttribute(
        "aria-label",
        `Your answer matched ${count} of ${PANEL_SIZE} neighbours.`,
    );
    const dots = panelFor(question, edition.id);
    for (const dotBucket of dots) {
        const dot = el("span");
        if (result.bucket && result.bucket !== "other") {
            if (dotBucket === result.bucket) dot.classList.add("is-match");
        }
        dot.setAttribute("aria-hidden", "true");
        dotGrid.append(dot);
    }
    const panelNote = el(
        "p",
        "panel-note",
        count > 0
            ? "Each dot is one of today's 60 neighbours. Coral dots gave your answer."
            : "No dot matched your answer — a true one-off.",
    );
    panel.append(panelHead, dotGrid, panelNote);

    const meta = el("div", "crowd-meta");
    const crowd = el("p");
    crowd.style.margin = "0";
    crowd.append(
        el("strong", "", "Your crowd: "),
        document.createTextNode(crowdLine(question, result.bucket)),
    );
    const picks = el("p");
    picks.style.margin = "0";
    picks.append(
        el("strong", "", "Crowd favourites: "),
        document.createTextNode(
            topBuckets(question, 3)
                .map((item) => `${item.label} ${item.count}`)
                .join(" · "),
        ),
    );
    meta.append(crowd, picks);

    refs.result.append(head, note, panel, meta);
}

function renderCardState(question, { syncInput = true } = {}) {
    const refs = cards.get(question.id);
    if (!refs) return;
    const state = questionState(progress, question.id);
    const locked = isLocked(state);
    const isBusy = busy.has(question.id);
    if (syncInput) refs.input.value = state.answer ?? "";
    refs.input.disabled = locked || isBusy;
    refs.submit.disabled = locked || isBusy;

    refs.article.classList.toggle("is-busy", isBusy);
    refs.article.classList.toggle(
        "is-valid",
        Boolean(locked && state.result?.valid),
    );
    refs.article.classList.toggle(
        "is-invalid",
        Boolean(!isBusy && state.result && !state.result.valid),
    );

    refs.status.className = "status-pill";
    if (isBusy) {
        refs.status.classList.add("is-open");
        refs.status.textContent = "Marking…";
        refs.submit.textContent = "Marking…";
        refs.submit.classList.remove("is-locked");
    } else if (locked && state.result?.valid) {
        refs.status.classList.add("is-valid");
        refs.status.textContent = "Valid";
        refs.submit.textContent = "Locked in";
        refs.submit.classList.add("is-locked");
    } else if (locked) {
        refs.status.classList.add("is-invalid");
        refs.status.textContent = "No tries left";
        refs.submit.textContent = "Out of tries";
        refs.submit.classList.add("is-locked");
    } else if (state.result && !state.result.valid) {
        refs.status.classList.add("is-invalid");
        refs.status.textContent = "Try again";
        refs.submit.textContent = "Try again";
        refs.submit.classList.remove("is-locked");
    } else {
        refs.status.classList.add("is-open");
        refs.status.textContent = "Open";
        refs.submit.textContent = "Mark answer";
        refs.submit.classList.remove("is-locked");
    }

    renderResult(question, refs, state.result, state.answer);
}

function errorDetail(payload) {
    if (typeof payload === "string") return payload;
    const raw =
        payload?.error?.message ??
        payload?.message ??
        payload?.error_description;
    return typeof raw === "string" ? raw : "";
}

async function requestMarking(question, answer) {
    if (!apiKey) {
        throw new AppError(
            "connect",
            "Connect Pollinations first — use Connect Pollinations in the header.",
        );
    }
    const options = {
        method: "POST",
        headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            model: MODEL,
            max_tokens: 200,
            temperature: 0.2,
            reasoning_effort: "low",
            response_format: { type: "json_object" },
            messages: [
                {
                    role: "system",
                    content: buildMarkerSystemPrompt(question),
                },
                { role: "user", content: buildMarkerPrompt(answer) },
            ],
        }),
    };
    if (typeof AbortSignal.timeout === "function") {
        options.signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    }

    let response;
    try {
        response = await fetch(API_URL, options);
    } catch (error) {
        throw new AppError(
            "network",
            error?.name === "TimeoutError" || error?.name === "AbortError"
                ? "The marker took too long. Try again."
                : "Could not reach Pollinations. Check your connection and try again.",
        );
    }

    const rawBody = await response.text().catch(() => "");
    let payload = null;
    try {
        payload = rawBody ? JSON.parse(rawBody) : null;
    } catch {
        payload = null;
    }
    const notice = response.headers.get("X-Pollinations-Notice");
    const plainText = rawBody.replace(/\s+/g, " ").trim().slice(0, 300);

    if (!response.ok) {
        const detail = errorDetail(payload) || (payload ? "" : plainText);
        if (response.status === 401 || response.status === 403) {
            throw new AppError(
                "auth",
                detail && notice
                    ? detail
                    : "Pollinations rejected this key. Disconnect and connect again.",
            );
        }
        if (response.status === 402) {
            throw new AppError(
                "balance",
                detail ||
                    notice ||
                    "Not enough Pollinations balance for this request.",
            );
        }
        if (response.status === 429) {
            throw new AppError(
                "rate",
                detail ||
                    "Rate limited by Pollinations. Wait a moment and try again.",
            );
        }
        throw new AppError(
            "api",
            detail || `Pollinations returned HTTP ${response.status}.`,
        );
    }

    const content = extractAssistantContent(payload);
    try {
        return parseMarkerContent(content, question);
    } catch {
        const message = content.replace(/\s+/g, " ").trim().slice(0, 300);
        if (notice) {
            throw new AppError(
                /balance|quest|credit/i.test(notice) ? "balance" : "api",
                message ||
                    plainText ||
                    "Pollinations could not mark this answer.",
            );
        }
        if (!payload && plainText) {
            throw new AppError(
                looksLikePlainNotice(plainText) ? "balance" : "invalid",
                looksLikePlainNotice(plainText)
                    ? plainText
                    : "The marker returned an unexpected response. Try again.",
            );
        }
        if (message && looksLikePlainNotice(message)) {
            throw new AppError("balance", message);
        }
        throw new AppError(
            "invalid",
            "The marker verdict was unreadable. Try again.",
        );
    }
}

function renderSummary() {
    const summary = summarizeEdition(edition, progress);
    dom.summaryBlurb.textContent = summary.tier.blurb;
    dom.summaryTotal.textContent = String(summary.total);
    dom.summaryTier.textContent = summary.tier.label;
    dom.summaryList.replaceChildren(
        ...summary.items.map((item) => {
            const row = el("li");
            const label = el(
                "span",
                "sum-q",
                `${item.number}. ${item.question.prompt}`,
            );
            const answer = el(
                "span",
                "sum-a",
                item.valid
                    ? `${item.answer} · ${item.count}/${PANEL_SIZE}`
                    : "No valid answer",
            );
            const points = el("span", "sum-p", `${item.points} pts`);
            row.append(label, answer, points);
            return row;
        }),
    );
    dom.sharePreview.textContent = shareText(edition, progress);
}

function afterProgressChange({ scroll = true } = {}) {
    const summary = summarizeEdition(edition, progress);
    if (!summary.completed) return;
    const wasHidden = dom.summary.hidden;
    renderSummary();
    dom.summary.hidden = false;
    if (wasHidden && scroll) {
        dom.summary.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
}

async function handleSubmit(event, question, refs) {
    event.preventDefault();
    if (busy.has(question.id)) return;
    const state = questionState(progress, question.id);
    if (isLocked(state)) return;
    setError(refs, "");

    let answer;
    try {
        answer = validateAnswerInput(refs.input.value);
    } catch (error) {
        setError(refs, error.message);
        refs.input.focus();
        return;
    }

    if (!apiKey) {
        setError(
            refs,
            "Connect Pollinations first — use Connect Pollinations in the header.",
        );
        highlightConnect();
        return;
    }

    busy.add(question.id);
    renderCardState(question, { syncInput: false });
    try {
        const marker = await requestMarking(question, answer);
        const attempts = (state.attempts ?? 0) + 1;
        if (marker.valid) {
            const count = countFor(question, marker.bucket);
            const points = scoreForCount(count);
            progress[question.id] = {
                attempts,
                answer,
                locked: true,
                result: { ...marker, count, points },
            };
        } else {
            progress[question.id] = {
                attempts,
                answer,
                locked: attempts >= MAX_ATTEMPTS,
                result: {
                    valid: false,
                    bucket: null,
                    note: marker.note,
                    count: null,
                    points: 0,
                },
            };
        }
        saveProgress();
        busy.delete(question.id);
        renderCardState(question);
        afterProgressChange();
    } catch (error) {
        busy.delete(question.id);
        renderCardState(question, { syncInput: false });
        refs.input.value = answer;
        setError(refs, error?.message || "Something went wrong. Try again.");
        if (error?.code === "connect") highlightConnect();
    }
}

async function copyText(text) {
    if (navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(text);
            return;
        } catch {
            // Fall through to the selection fallback.
        }
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand?.("copy");
    area.remove();
    if (!ok) throw new Error("copy failed");
}

async function handleShare() {
    const text = shareText(edition, progress);
    try {
        await copyText(text);
        dom.shareStatus.textContent = "Copied to clipboard.";
    } catch {
        dom.shareStatus.textContent =
            "Could not copy automatically — open 'Show the share text' below.";
    }
}

function updateClock() {
    const now = new Date();
    const remaining = msUntilNextEdition(now);
    const text = formatCountdown(remaining);
    dom.countdown.textContent = text;
    if (toUtcDateKey(now) !== edition.id) {
        dom.reloadBanner.hidden = false;
    }
}

function bindEvents() {
    dom.shareButton.addEventListener("click", handleShare);
    dom.reloadButton.addEventListener("click", () => window.location.reload());
}

function setApiKey(key) {
    const next = typeof key === "string" && key.length > 0 ? key : null;
    if (next === apiKey) return;
    apiKey = next;
    document.body.classList.toggle("is-connected", Boolean(apiKey));
}

async function setupConnect() {
    try {
        await customElements.whenDefined("polli-connect");
        const widget = document.querySelector("polli-connect");
        if (!widget) return;
        const sync = () =>
            setApiKey(typeof widget.apiKey === "string" ? widget.apiKey : null);
        widget.addEventListener("change", sync);
        sync();
        let attempts = 0;
        const timer = window.setInterval(() => {
            attempts += 1;
            if (widget.apiKey) {
                sync();
                window.clearInterval(timer);
            } else if (attempts >= 20) {
                window.clearInterval(timer);
            }
        }, 250);
    } catch {
        // The connect script is optional until the visitor submits an answer.
    }
}

function init() {
    const now = new Date();
    edition = editionForDate(now);
    storageKey = `${STORAGE_PREFIX}${edition.id}`;
    loadProgress();
    cacheDom();
    renderHeader();
    renderQuestions();
    bindEvents();
    updateClock();
    window.setInterval(updateClock, 1000);
    const summary = summarizeEdition(edition, progress);
    if (summary.completed) afterProgressChange({ scroll: false });
    setupConnect();
}

init();

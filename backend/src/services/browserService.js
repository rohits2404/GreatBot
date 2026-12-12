import Browserbase from "@browserbasehq/sdk";
import { browserbase, Stagehand } from "@browserbasehq/stagehand";
import {
    normalizeSearchResults,
    truncateText,
    validateUrl,
} from "../data/assets.js";

function getBrowserbaseClient() {
    const apiKey = process.env.BROWSERBASE_API_KEY;
    if (!apiKey)
        throw new Error(
            "BROWSERBASE_API_KEY Is Not Configured In Server Environment Variables.",
        );
    return { apiKey, bb: new Browserbase({ apiKey }) };
}

export async function performBrowserbaseSearch({ query, maxResults = 5 }) {
    if (!query) throw new Error("Search Query Cannot Be Empty.");

    const { bb } = getBrowserbaseClient();

    const response = await bb.search.web({
        query,
        numResults: maxResults,
        provider: "parallel",
        mode: "advanced",
    });
    return {
        provider: "browserbase",
        query,
        results: normalizeSearchResults(response?.results),
    };
}

export async function createBrowserSession() {
    const { apiKey, bb } = getBrowserbaseClient();
    const projectId = process.env.BROWSERBASE_PROJECT_ID;
    let browser = null;
    let stagehand = null;
    let page = null;
    let liveViewUrl = "";

    try {
        browser = await browserbase.launch({
            apiKey,
            ...(projectId ? { projectId } : {}),
            browserSettings: {
                blockAds: true,
                solveCaptchas: true,
                recordSession: true,
                logSession: true,
            },
        });

        if (browser.sessionId) {
            const debug = await bb.sessions
                .debug(browser.sessionId)
                .catch(() => null);
            liveViewUrl =
                debug?.debuggerFullscreenUrl || debug?.debuggerUrl || "";
        }

        stagehand = await Stagehand.create({ browser });
        page = await stagehand.browser.context.activePage();
    } catch (err) {
        await browser?.close?.().catch(() => {});
        throw new Error(
            `Browserbase Cloud Browser Session Failed: ${err.message}`,
        );
    }

    const sessionId = browser.sessionId || "";

    return {
        engine: "stagehand",
        sessionId,
        liveViewUrl,
        browser,
        stagehand,
        page,
        async close() {
            await stagehand?.close().catch(() => {});
            await browser?.close().catch(() => {});
            if (sessionId) {
                await bb.sessions
                    .update(sessionId, {
                        ...(projectId ? { projectId } : {}),
                        status: "REQUEST_RELEASE",
                    })
                    .catch(() => {});
            }
        },
    };
}

export async function browserNavigate(session, rawUrl) {
    const safeUrl = validateUrl(rawUrl);
    const page = session.page;
    await page.goto(safeUrl);
    await page.waitForLoadState("domcontentloaded").catch(() => {});

    const finalUrl = await page.url();
    validateUrl(finalUrl);

    const extracted = await browserExtractText(session);

    return {
        url: finalUrl,
        title: extracted.title,
        text: extracted.text,
        collectedUrls: [...new Set((extracted.links || []).map((l) => l.href))],
    };
}

export async function browserExtractText(session) {
    const page = session.page;
    let data = { title: "", text: "", links: [] };

    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            await page.waitForLoadState("domcontentloaded").catch(() => {});
            data = await page.evaluate(() => {
                const title = document.title || "";

                const mainEl =
                    document.querySelector(
                        'main, article, [role="main"], #content',
                    ) || document.body;

                const clone = mainEl ? mainEl.cloneNode(true) : null;

                if (clone) {
                    clone
                        .querySelectorAll(
                            "script, style, noscript, svg, nav, header, footer",
                        )
                        .forEach((el) => el.remove());
                }

                const text = (
                    clone?.innerText ||
                    document.body?.innerText ||
                    ""
                )
                    .replace(/\n{3,}/g, "\n\n")
                    .trim();

                const links = Array.from(document.querySelectorAll("a[href]"))
                    .map((a) => ({
                        text: (a.innerText || "").trim().slice(0, 80),
                        href:
                            typeof a.href === "string"
                                ? a.href
                                : a.getAttribute("href") || "",
                    }))
                    .filter(
                        (l) =>
                            l.href.startsWith("http://") ||
                            l.href.startsWith("https://"),
                    )
                    .slice(0, 20);

                return { title, text, links };
            });
            if (data.text || data.title) break;
        } catch {
            await page.waitForTimeout(500).catch(() => {});
        }
    }

    const truncatedText = truncateText(data.text, 3500, "characters");

    return {
        url: await page.url(),
        title: data.title || (await page.title().catch(() => "")),
        text: truncatedText,
        links: data.links || [],
    };
}

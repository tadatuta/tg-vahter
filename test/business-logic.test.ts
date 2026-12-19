import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { describe, type TestContext } from "node:test";
import Database from "better-sqlite3";
import { formatAlertError, formatSuccessfulBanAlert } from "../src/alerts";
import { loadConfig } from "../src/config";
import * as db from "../src/db";
import {
    getSpamHeuristic,
    hasLatinInsideCyrillicWord,
    hasNonAllowedCharacters,
    initHeuristics,
    isSpam,
} from "../src/heuristics";
import { extractContent } from "../src/handlers/message";
import { initLogger } from "../src/logger";

initLogger(undefined, "error");

function patchEnv(t: TestContext, values: Record<string, string | undefined>): void {
    const previous = new Map<string, string | undefined>();
    for (const [key, value] of Object.entries(values)) {
        previous.set(key, process.env[key]);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
    t.after(() => {
        for (const [key, value] of previous) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
}

function setupDb(t: TestContext): string {
    const dir = mkdtempSync(path.join(tmpdir(), "vahter-test-"));
    const dbPath = path.join(dir, "vahter.db");
    db.initDatabase(dbPath);
    t.after(() => {
        db.closeDatabase();
        rmSync(dir, { recursive: true, force: true });
    });
    return dbPath;
}

describe("configuration", () => {
    test("production requires an explicit Telegram API root", (t) => {
        patchEnv(t, {
            NODE_ENV: "production",
            BOT_TOKEN: "token",
            SUPER_ADMIN_IDS: "1",
            SPAM_REGEX: "spam",
            TELEGRAM_API_ROOT: undefined,
            TELEGRAM_PROXY_URL: undefined,
        });
        assert.throws(() => loadConfig(), /TELEGRAM_API_ROOT is required/);
    });

    test("safe IDs, empty regex, API root and alert chat are parsed exactly", (t) => {
        patchEnv(t, {
            NODE_ENV: "production",
            BOT_TOKEN: "token",
            SUPER_ADMIN_IDS: "1,2",
            ADMIN_IDS: undefined,
            SPAM_REGEX: "",
            TELEGRAM_API_ROOT: "https://proxy.example.com/telegram/",
            TELEGRAM_PROXY_URL: undefined,
            ALERT_CHAT_ID: "-100123",
        });
        const config = loadConfig();
        assert.deepEqual(config.superAdminIds, [1, 2]);
        assert.equal(config.spamRegex, "");
        assert.equal(config.alertChatId, -100123);
        assert.equal(config.telegramApiRoot, "https://proxy.example.com/telegram");
    });

    test("production rejects insecure or obsolete proxy configuration", (t) => {
        patchEnv(t, {
            NODE_ENV: "production",
            BOT_TOKEN: "token",
            SPAM_REGEX: "spam",
            TELEGRAM_API_ROOT: "http://proxy.example.com",
            TELEGRAM_PROXY_URL: undefined,
        });
        assert.throws(() => loadConfig(), /must use https:\/\/ in production/);

        process.env.TELEGRAM_API_ROOT = "";
        process.env.TELEGRAM_PROXY_URL = "http://proxy.example.com:8080";
        assert.throws(() => loadConfig(), /set TELEGRAM_API_ROOT instead/);
    });

    test("unsafe or fractional Telegram IDs are rejected", (t) => {
        patchEnv(t, {
            NODE_ENV: "test",
            BOT_TOKEN: "token",
            SUPER_ADMIN_IDS: "1.5",
            SPAM_REGEX: "spam",
        });
        assert.throws(() => loadConfig(), /safe positive integer/);
    });
});

describe("heuristics", () => {
    test("empty configured regex keeps built-in heuristics enabled", () => {
        initHeuristics("");
        assert.equal(isSpam("ordinary text"), false);
        assert.equal(isSpam("https://t.me/+InviteCode"), true);
    });

    test("invalid regex fails startup instead of silently disabling protection", () => {
        assert.throws(() => initHeuristics("["), /Invalid spam regex/);
    });

    test("configured regex and Unicode normalization report their source", () => {
        initHeuristics("spam");
        assert.equal(getSpamHeuristic("ＳＰＡＭ"), "configured_regex");
        assert.equal(getSpamHeuristic("zero\u200Bwidth"), "disallowed_unicode_control");
    });

    test("each listed word triggers its own group regardless of case", () => {
        initHeuristics("");
        for (const word of ["проба", "пробу", "пробы", "пробник", "пробника", "пробники", "пробничи"]) {
            assert.equal(getSpamHeuristic(`«${word.toUpperCase()}»!`), "sample_keyword", word);
        }
        for (const word of [
            "продвижение", "куплю", "продам", "срочно", "оплата", "залетай",
            "напиши", "вложений", "деньги", "работа", "usdt", "крипта",
        ]) {
            assert.equal(getSpamHeuristic(`🔥${word.toUpperCase()}!`), "promotion_keyword", word);
        }
        assert.equal(getSpamHeuristic("Есть ПрОбУ?"), "sample_keyword");
        assert.equal(getSpamHeuristic("100 UsDt"), "promotion_keyword");
    });

    test("keyword rules ignore matches inside words and identifiers", () => {
        initHeuristics("");
        for (const text of [
            "попробуем", "пробниками", "работаю", "подработка", "предоплата", "бессрочно", "usdt20", "мой_пробник",
        ]) {
            assert.equal(getSpamHeuristic(text), undefined, text);
        }
    });

    test("normal Unicode and emoji remain allowed while unsafe controls are rejected", () => {
        assert.equal(hasNonAllowedCharacters("Привет, мир 👨‍👩‍👧‍👦 — 100 ₽"), false);
        assert.equal(hasNonAllowedCharacters("Café, 中文, العربية"), false);
        assert.equal(hasNonAllowedCharacters("zero\u200Bwidth"), true);
        assert.equal(hasNonAllowedCharacters("bidi\u202Eoverride"), true);
        assert.equal(hasNonAllowedCharacters("private\uE000use"), true);
    });

    test("mixed Latin/Cyrillic words are detected without flagging separate words", () => {
        assert.equal(hasLatinInsideCyrillicWord("приветhello"), true);
        assert.equal(hasLatinInsideCyrillicWord("привéт"), true);
        assert.equal(hasLatinInsideCyrillicWord("Telegram-канал"), false);
        assert.equal(hasLatinInsideCyrillicWord("hello привет"), false);
    });

    test("Greek letters mixed with Cyrillic in a word trigger a distinct heuristic", () => {
        initHeuristics("");
        for (const text of ["мεста", "μεстα", "ηυжηы", "λюδи", "чεрεз дεнь", "м𝛆ста"]) {
            assert.equal(getSpamHeuristic(text), "mixed_greek_cyrillic_word", text);
        }
        assert.equal(hasLatinInsideCyrillicWord("мεста"), false);
        assert.equal(getSpamHeuristic("мεста зарaботок"), "mixed_latin_cyrillic_word");
    });

    test("Greek text and symbols outside Cyrillic words are allowed", () => {
        initHeuristics("");
        for (const text of ["Καλημέρα κόσμε", "коэффициент α", "β-версия", "угол (π)", "αBeta"]) {
            assert.equal(getSpamHeuristic(text), undefined, text);
        }
    });
});

describe("content extraction", () => {
    test("caption and hidden text_link URLs are combined", () => {
        const content = extractContent({
            message_id: 1,
            date: 1,
            chat: { id: -1, type: "supergroup", title: "x" },
            caption: "Открыть",
            caption_entities: [{
                offset: 0,
                length: 7,
                type: "text_link",
                url: "https://t.me/+HiddenInvite",
            }],
        } as never);
        assert.equal(content.type, "caption");
        assert.match(content.text ?? "", /HiddenInvite/);
    });

    test("non-text content remains non-counting", () => {
        const content = extractContent({
            message_id: 1,
            date: 1,
            chat: { id: -1, type: "supergroup", title: "x" },
            photo: [],
        } as never);
        assert.deepEqual(content, { type: "non_text" });
    });
});

describe("alerts", () => {
    test("quotes cannot inject HTML and missing content has a fallback", () => {
        const input = { userId: 1, chatId: -2, reason: "#manual <reason>" };
        assert.match(formatSuccessfulBanAlert(input), /#ban #manual &lt;reason&gt; -2/);
        assert.match(formatSuccessfulBanAlert(input), /<blockquote>\[сообщение недоступно\]<\/blockquote>/);
        assert.match(formatSuccessfulBanAlert({ ...input, quote: "</blockquote>&" }),
            /<blockquote>&lt;\/blockquote&gt;&amp;<\/blockquote>/);
    });

    test("technical errors include nested causes and redact bot tokens", () => {
        const error = new Error("request to /bot123:secret_token failed", {
            cause: new Error("ECONNRESET"),
        });
        assert.equal(formatAlertError(error), "Error: request to /bot[REDACTED] failed; Error: ECONNRESET");
    });

    test("successful ban alert includes the user, reason and a safe message quote", () => {
        const alert = formatSuccessfulBanAlert({
            userId: 42,
            chatId: -100500,
            displayName: "@spammer",
            reason: "#unicode",
            chatTitle: "Чат <тест> & друзья",
            quote: "невидимый\u202Eтекст",
        });

        assert.equal(alert, [
            "@spammer (42)",
            "#ban #unicode Чат &lt;тест&gt; &amp; друзья -100500",
            "успешно забанен в чате -100500.",
            "",
            "<blockquote>невидимый\\u{202E}текст</blockquote>",
        ].join("\n"));
    });
});

describe("database", () => {
    test("two unique approved messages grant permanent per-chat trust", (t) => {
        setupDb(t);
        const base = {
            userId: 10,
            chatId: -100,
            username: "u10",
            firstName: "User",
            text: "clean",
            contentType: "text",
        };

        const first = db.approveProbationMessage({ ...base, updateId: 1, messageId: 11 });
        const duplicate = db.approveProbationMessage({ ...base, updateId: 2, messageId: 11 });
        const second = db.approveProbationMessage({ ...base, updateId: 3, messageId: 12 });

        assert.deepEqual(first, {
            approvedMessages: 1,
            trusted: false,
            duplicateMessage: false,
            probationNumber: 1,
        });
        assert.equal(duplicate.duplicateMessage, true);
        assert.equal(duplicate.approvedMessages, 1);
        assert.equal(second.trusted, true);
        assert.equal(db.isTrustedUser(10, -100), true);
        assert.equal(db.isTrustedUser(10, -200), false);
    });

    test("global spammer and blacklist state survive database reopen", (t) => {
        const dbPath = setupDb(t);
        db.recordSpammer({
            updateId: 1,
            messageId: 1,
            userId: 20,
            chatId: -100,
            reason: "test",
            text: "spam",
            contentType: "text",
        });
        db.addToBlacklist(21, 1, "manual");
        db.closeDatabase();
        db.initDatabase(dbPath);
        assert.equal(db.isSpammer(20), true);
        assert.equal(db.isBlacklisted(21), true);
        assert.deepEqual(db.getGlobalBanReason(20), { source: "spammer", reason: "test" });
        assert.deepEqual(db.getGlobalBanReason(21), { source: "blacklist", reason: "manual" });
    });

    test("banned texts persist without truncation and match only case differences", (t) => {
        const dbPath = setupDb(t);
        const text = "Предложение " + "а".repeat(4096);
        assert.equal(db.addBannedMessageText(text, 1, -100, 1), true);
        assert.equal(db.addBannedMessageText(text.toUpperCase(), 1, -200, 2), false);
        assert.equal(db.addBannedMessageText("", 1, -100, 3), false);
        db.closeDatabase();
        db.initDatabase(dbPath);
        assert.equal(db.isBannedMessageText(text.toUpperCase()), true);
        assert.equal(db.isBannedMessageText(text + "б"), false);
        assert.equal(db.isBannedMessageText(text.slice(0, 4096)), false);
        assert.equal(db.isBannedMessageText(""), false);
    });

    test("update IDs are claimed only once", (t) => {
        setupDb(t);
        assert.equal(db.claimUpdate(100), true);
        assert.equal(db.claimUpdate(100), false);
        db.releaseUpdate(100);
        assert.equal(db.claimUpdate(100), true);
    });

    test("legacy schema migrates transactionally without granting global DB-admin rights", (t) => {
        const dir = mkdtempSync(path.join(tmpdir(), "vahter-legacy-"));
        const dbPath = path.join(dir, "legacy.db");
        const legacy = new Database(dbPath);
        legacy.exec(`
            CREATE TABLE new_users (
                user_id INTEGER NOT NULL, chat_id INTEGER NOT NULL,
                username TEXT, first_name TEXT, joined_at INTEGER NOT NULL DEFAULT (unixepoch()),
                PRIMARY KEY (user_id, chat_id)
            );
            CREATE TABLE spammers (
                user_id INTEGER PRIMARY KEY, username TEXT, reason TEXT,
                banned_at INTEGER NOT NULL DEFAULT (unixepoch())
            );
            CREATE TABLE blacklist (
                user_id INTEGER PRIMARY KEY, added_by INTEGER, reason TEXT,
                added_at INTEGER NOT NULL DEFAULT (unixepoch())
            );
            CREATE TABLE admins (user_id INTEGER PRIMARY KEY, added_at INTEGER NOT NULL DEFAULT (unixepoch()));
            CREATE TABLE message_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
                chat_id INTEGER NOT NULL, message_text TEXT,
                logged_at INTEGER NOT NULL DEFAULT (unixepoch())
            );
            INSERT INTO message_log (user_id, chat_id, message_text) VALUES (30, -300, 'legacy clean');
            INSERT INTO admins (user_id) VALUES (99);
        `);
        legacy.close();

        db.initDatabase(dbPath);
        t.after(() => {
            db.closeDatabase();
            rmSync(dir, { recursive: true, force: true });
        });

        assert.equal(db.getSchemaVersion(), 3);
        assert.deepEqual(db.getChatUserState(30, -300), {
            approvedMessages: 1,
            trusted: false,
        });
        assert.equal(db.isChatAdmin(99, -300), false);

        const check = new Database(dbPath, { readonly: true });
        try {
            const tables = check.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()
                .map((row) => (row as { name: string }).name);
            assert.ok(tables.includes("legacy_admins"));
            assert.ok(!tables.includes("admins"));
        } finally {
            check.close();
        }
    });
});

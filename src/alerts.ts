import { GrammyError, HttpError, type Api } from "grammy";
import { logger, serializeError } from "./logger";

let api: Api | undefined;
let alertChatId: number | undefined;
let connectivityFailure = false;
let lastAlertAt = 0;

const ALERT_COOLDOWN_MS = 60_000;
const BAN_REASON_MAX_LENGTH = 800;
const BAN_QUOTE_MAX_LENGTH = 2_400;

export interface SuccessfulBanAlert {
    userId: number;
    chatId: number;
    displayName?: string;
    chatTitle?: string;
    reason: string;
    quote?: string;
}

function makeInvisibleCharactersVisible(value: string): string {
    return Array.from(value, (character) => {
        if (character === "\n" || character === "\r" || character === "\t") {
            return character;
        }
        if (!/\p{C}/u.test(character)) return character;
        return `\\u{${character.codePointAt(0)?.toString(16).toUpperCase()}}`;
    }).join("");
}

function truncateAlertField(value: string, maximumLength: number): string {
    const safeValue = makeInvisibleCharactersVisible(value).trim();
    if (safeValue.length <= maximumLength) return safeValue;
    return `${safeValue.slice(0, maximumLength - 1)}…`;
}

function escapeHtml(value: string): string {
    return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function formatChat(chatId: number, chatTitle?: string): string {
    return [chatTitle ? truncateAlertField(chatTitle, 200) : undefined, chatId]
        .filter((part) => part !== undefined).join(" ");
}

export function formatAlertError(error: unknown): string {
    let detail: string;
    if (error instanceof GrammyError) {
        detail = `Telegram ${error.error_code}: ${error.description}`;
    } else if (error instanceof HttpError) {
        detail = `${error.message}: ${formatAlertError(error.error)}`;
    } else if (error instanceof Error) {
        detail = `${error.name}: ${error.message}`;
        if (error.cause && error.cause !== error) detail += `; ${formatAlertError(error.cause)}`;
    } else {
        detail = String(error);
    }
    // Telegram request URLs can contain the bot token.
    return truncateAlertField(detail.replace(/bot\d+:[A-Za-z0-9_-]+/g, "bot[REDACTED]"), 1200);
}

export function formatSuccessfulBanAlert(input: SuccessfulBanAlert): string {
    const displayName = input.displayName
        ? `${truncateAlertField(input.displayName, 200)} (${input.userId})`
        : String(input.userId);
    const reason = truncateAlertField(input.reason, BAN_REASON_MAX_LENGTH);
    const quote = input.quote
        ? truncateAlertField(input.quote, BAN_QUOTE_MAX_LENGTH)
        : "[сообщение недоступно]";

    return [
        escapeHtml(displayName),
        escapeHtml(`#ban ${reason} ${formatChat(input.chatId, input.chatTitle)}`),
        `успешно забанен в чате ${input.chatId}.`,
        "",
        `<blockquote>${escapeHtml(quote)}</blockquote>`,
    ].join("\n");
}

export function initAlerts(botApi: Api, chatId: number | undefined): void {
    api = botApi;
    alertChatId = chatId;
}

async function sendAlertMessage(message: string, force: boolean, icon: string, html = false): Promise<void> {
    if (!api || alertChatId === undefined) return;
    const now = Date.now();
    if (!force && now - lastAlertAt < ALERT_COOLDOWN_MS) return;

    lastAlertAt = now;
    try {
        const signal = AbortSignal.timeout(5_000) as unknown as Parameters<Api["sendMessage"]>[3];
        await api.sendMessage(
            alertChatId,
            icon ? `${icon} VahterBot\n${message}` : message,
            html ? { parse_mode: "HTML" } : {},
            signal
        );
    } catch (error) {
        logger.error("Failed to send operational alert", {
            event: "alert.send_failed",
            error: serializeError(error),
        });
    }
}

export async function sendAlert(message: string, force = false): Promise<void> {
    await sendAlertMessage(message, force, "⚠️");
}

export async function sendSuccessfulBanAlert(input: SuccessfulBanAlert): Promise<void> {
    await sendAlertMessage(formatSuccessfulBanAlert(input), true, "", true);
}

export function markConnectivityFailure(): void {
    connectivityFailure = true;
}

export async function notifyConnectivityRestored(): Promise<void> {
    if (!connectivityFailure) return;
    connectivityFailure = false;
    await sendAlert("Связь с Telegram восстановлена.", true);
}

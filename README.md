# VahterBot

Антиспам-бот для Telegram на TypeScript, grammY и SQLite. Production runtime — один
Docker-контейнер на Ubuntu VM с long polling через обязательный Telegram Bot API
reverse proxy.

## Правила

- Проверяются первые два текстовых сообщения или caption каждого пользователя в чате.
- Скрытые URL из Telegram entities входят в проверяемый текст.
- Нетекстовые сообщения не засчитываются.
- После двух чистых сообщений доверие сохраняется, включая rejoin.
- Blacklist и spammers глобальны; администраторы локальны для чата.
- `/spam` ответом на сообщение сохраняет его текст или caption как глобальный образец для автобана. При точном совпадении без учёта регистра в одном из двух проверяемых сообщений (включая их редактирование) пользователь блокируется, сообщение удаляется. Пробелы, переносы строк и пунктуация значимы; форматирование и скрытые URL не участвуют в сравнении с образцом, но URL по-прежнему проверяются эвристиками.
- Образцы сохраняются после перезапуска; проверяются только последующие сообщения и правки, без пересмотра истории. `/spam <user_id>` и сообщения без текста/caption не создают образец. `/unspam` снимает блокировку пользователя, сохраняя образцы сообщений.
- `sender_chat` пропускается.

## Локальная разработка

```bash
cp .env.example .env
# Для development TELEGRAM_API_ROOT необязателен.
npm ci
npm run dev
```

## Проверка

```bash
npm run check
docker compose config --quiet
docker build -t vahterbot:local .
```

## Production

```bash
cp .env.example .env
chmod 600 .env
docker compose build
docker compose up -d
docker compose logs -f bot
```

Рабочая база находится в named volume `vahter-data`. Object Storage не монтируется.
Регулярные backups не настроены по принятому решению владельца.

## Документация

- [Аудит](docs/AUDIT.md)
- [Принятые решения](docs/DECISIONS.md)
- [Runbook миграции](docs/MIGRATION.md)

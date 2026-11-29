import { queryEvents, safeUrl, visibleEvents } from "./index.js";

const sections = {
  olympiad: "🏆 Олимпиады",
  ctf: "🚩 CTF",
  hackathon: "💻 Хакатоны",
  grant: "💰 Гранты",
};
const btn = (text, callback_data) => ({ text, callback_data });
const home = () => [btn("🏠 Главное меню", "home")];
const escapeHtml = (text) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
function panel(text, rows) {
  const [heading, ...body] = text.split("\n");
  return {
    text: ["<b>" + escapeHtml(heading) + "</b>", ...body.map(escapeHtml)].join("\n"),
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: rows },
  };
}
const categories = Object.entries(sections).map(([id, name]) =>
  btn(name, "category:" + id),
);
const mainMenu = () =>
  panel("ITolympics\n\nВыбери раздел или найди соревнование по названию.", [
    [btn("🔍 Поиск мероприятий", "search")],
    categories.slice(0, 2),
    [btn("🌍 Международные олимпиады", "international")],
    [btn("📅 Календарь ФСП", "fsp")],
    categories.slice(2),
    [btn("🧠 Соревнования по ИИ", "topic:ai"), btn("🟢 Идёт регистрация", "topic:open")],
    [btn("⚙️ Фильтры", "filters"), btn("🔔 Подписки", "subs")],
  ]);
const options = {
  ai: ["Искусственный интеллект", "tag", "ai"],
  online: ["Онлайн", "format", "online"],
  free: ["Бесплатно", "free", true],
  open: ["Регистрация открыта", "registration_open", true],
  cash: ["Денежные призы", "cash", true],
  allowed: ["ИИ разрешён правилами", "ai_policy", "allowed"],
};
const CATEGORY_LABELS = {
  ...sections,
  ai: "ИИ",
  ml: "Машинное обучение",
  programming: "Программирование",
};
const clean = (value, max = 200) =>
  String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, max);

async function telegram(env, method, data) {
  const response = await fetch(
    `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`,
    {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(12000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    },
  );
  const result = await response.json().catch(() => ({}));
  if (
    method === "editMessageText" &&
    result.error_code === 400 &&
    result.description?.includes("message is not modified")
  )
    return;
  if (!response.ok || !result.ok) {
    const reason = String(result.description ?? "").match(
      /bot was blocked|chat not found|message thread not found|BUTTON_DATA_INVALID|bot can't initiate conversation/i,
    )?.[0];
    console.error("Telegram rejected request", method, response.status, result.error_code ?? 0, reason ?? "");
    throw new Error("Telegram " + method + " failed");
  }
  if (method === "sendMessage") {
    console.info("Telegram message sent", result.result?.message_id);
  }
}
const emptyState = () => ({ mode: "browse", query: {}, page: 0 });

function queryLabel(q) {
  return (
    [
      q.q,
      (q.olympiad_scope === "international" ? "Международные олимпиады с допуском из России" :
        q.olympiad_scope === "domestic" ? "Российские олимпиады" : CATEGORY_LABELS[q.category] || q.category),
      q.tag === "fsp" && "Календарь ФСП",
      ...Object.values(options)
        .filter(([, key, v]) => q[key] === v)
        .map(([label]) => label),
      q.start_from && "Начало от " + q.start_from,
      q.deadline_to && "Дедлайн до " + q.deadline_to,
      q.registration_end_to && "Регистрация до " + q.registration_end_to,
    ]
      .filter(Boolean)
      .join(" · ") || "Все мероприятия"
  );
}

async function saved(db, uid) {
  return (
    await db
      .prepare(
        "SELECT id,name,query_json FROM saved_filters WHERE user_id=? ORDER BY created_at,id LIMIT 20",
      )
      .bind(uid)
      .all()
  ).results;
}
function filterPanel(state, filters) {
  return panel("Фильтры · " + queryLabel(state.query), [
    ...Object.entries(options).map(([id, [label, key, value]]) => [
      btn((state.query[key] === value ? "✓ " : "") + label, "option:" + id),
    ]),
    [
      btn("Начало от даты", "date:start_from"),
      btn("Дедлайн до даты", "date:deadline_to"),
    ],
    [btn("Регистрация до даты", "date:registration_end_to")],
    [btn("Показать результаты", "catalog"), btn("Сбросить", "reset")],
    [btn("Сохранить набор", "save")],
    ...filters.map((f) => [
      btn(clean(f.name, 45), "load:" + f.id),
      btn("Удалить", "delete:" + f.id),
    ]),
    home(),
  ]);
}
async function results(db, uid, state) {
  const size = 5;
  const result = await queryEvents(
    db,
    { ...state.query, page: Math.floor(state.page / 8) + 1 },
    uid,
  );
  if (state.page && state.page * size >= result.total) {
    state.page = 0;
    return results(db, uid, state);
  }
  const offset = (state.page % 8) * size;
  const entries = result.items.slice(offset, offset + size);
  const rows = entries.map((event, i) => [
    btn(`${state.page * size + i + 1}. ${clean(event.title, 42)}`, "event:" + event.id),
  ]);
  const listing = entries.map((event, i) => {
    const dates = [event.start, event.end].filter((date, index) => date && (index === 0 || date !== event.start));
    const when = dates.map(dateLabel).join(" — ") ||
      (event.source === "ФСП" ? clean(event.description, 80).replace(/^Даты по календарю ФСП — /, "") : "");
    const registration = event.registration_end && event.registration_open !== false
      ? "Заявки до " + dateLabel(event.registration_end)
      : "";
    const meta = [when, formatLabel(event.format), registration].filter(Boolean).join(" · ");
    return `${state.page * size + i + 1}. ${clean(event.title, 150)}${meta ? "\n" + meta : ""}`;
  }).join("\n\n");
  const nav = [];
  if (state.page > 0) nav.push(btn("← Назад", "page:" + (state.page - 1)));
  if ((state.page + 1) * size < result.total)
    nav.push(btn("Далее →", "page:" + (state.page + 1)));
  if (nav.length) rows.push(nav);
  rows.push([btn("🔍 Искать с этими фильтрами", "search:here")]);
  rows.push(
    [btn("⚙️ Фильтры", "filters"), btn("Сохранить поиск", "save")],
    home(),
  );
  return panel(
    queryLabel(state.query) +
      "\n" +
      (result.total
        ? `Найдено: ${result.total}. Страница ${state.page + 1} из ${Math.ceil(result.total / size)}.`
        : "Подходящих мероприятий пока нет. Измени запрос или фильтры.") +
      (listing ? "\n\n" + listing : ""),
    rows,
  );
}
function dateLabel(value) {
  if (!value) return "";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match) return match[3] + "." + match[2] + "." + match[1];
  if (!/(Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) return value;
  return new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Moscow" })
    .format(new Date(value)) + " МСК";
}

function formatLabel(value) {
  const formats = { online: "Онлайн", onsite: "Очно", offline: "Очно", hybrid: "Гибрид" };
  return Object.hasOwn(formats, value) ? formats[value] : value;
}

function detail(e) {
  const known = (value, limit) => {
    const text = clean(value, limit);
    return /^неизвестно[.!]?$/iu.test(text) ? "" : text;
  };
  const description = known(e.description, 650);
  const fields = [
    ["Регистрация до", dateLabel(e.registration_end)],
    ["Начало мероприятия", dateLabel(e.start)],
    ["Конец мероприятия", dateLabel(e.end)],
    ["Регистрация с", dateLabel(e.registration_start)],
    ["Дедлайн", dateLabel(e.deadline)],
    ["Формат", formatLabel(e.format)],
    ["Призы", e.prize],
    ["Ограничения", e.restrictions],
    ["Правила об ИИ", e.ai_policy],
    ["Источник", e.source],
  ];
  const buttons = [];
  const registrationUrl = safeUrl(e.registration_url);
  const sourceUrl = safeUrl(e.url);
  if (registrationUrl && e.registration_open !== 0 && e.registration_open !== false)
    buttons.push({ text: "📝 Зарегистрироваться", url: registrationUrl });
  if (sourceUrl) buttons.push({ text: "↗ Источник", url: sourceUrl });
  return panel(
    [
      clean(e.title, 220),
      [CATEGORY_LABELS[e.category] || e.category,
        e.registration_open === 1 ? "🟢 Регистрация открыта" :
          e.registration_open === 0 ? "Регистрация закрыта" : ""].filter(Boolean).join(" · "),
      ...fields
        .map(([label, value]) => [label, known(value, 180)])
        .filter(([, value]) => value)
        .map(([label, value]) => label + ": " + value),
      description ? "\n" + description : "",
    ]
      .filter(Boolean)
      .join("\n"),
    [
      ...(buttons.length ? [buttons] : []),
      [btn("← Результаты", "catalog")],
      home(),
    ],
  );
}
function subscriptions(settings, filters) {
  const selected = settings.filter_ids || [];
  const rows = filters.map((f) => [
    btn(
      (!selected.length || selected.includes(f.id) ? "✓ " : "") +
        clean(f.name, 45),
      "scope:" + f.id,
    ),
  ]);
  return panel(
    "Ежедневная сводка: " +
      (settings.enabled ? "включена" : "выключена") +
      "\nВремя: " +
      settings.time +
      " · " +
      settings.timezone +
      "\n" +
      (filters.length
        ? "Отмечены наборы для подбора новых мероприятий."
        : "Сначала сохраните набор через «Фильтры»."),
    [
      [btn(settings.enabled ? "Выключить сводку" : "Включить сводку", "daily")],
      ...rows,
      [btn("Время и часовой пояс", "clock")],
      [btn("⚙️ Фильтры", "filters")],
      home(),
    ],
  );
}

async function screen(db, uid, state, settings, action, text) {
  const filters = () => saved(db, uid);
  const showFilters = async () => filterPanel(state, await filters());
  const showSubs = async () => subscriptions(settings, await filters());
  const updateSettings = () =>
    db
      .prepare(
        "UPDATE users SET settings_json=?,updated_at=? WHERE telegram_id=?",
      )
      .bind(
        JSON.stringify({ ...settings, urgent: false }),
        new Date().toISOString(),
        uid,
      )
      .run();
  if (
    action === "home" ||
    (text && /^\/(?:start|menu)(?:@\w+)?(?:\s|$)/i.test(text))
  ) {
    state.mode = "browse";
    return mainMenu();
  }
  if (action === "search" || action === "search:here" || text === "/search") {
    if (action !== "search:here") state.query = {};
    else delete state.query.q;
    state.mode = "search";
    state.page = 0;
    return panel(
      "Поиск\n\nНапиши название или тему, например «ИИ», «CTF» или «ЮKassa».",
      [home()],
    );
  }
  if (action === "topic:ai" || action === "topic:open") {
    state.query = action === "topic:ai" ? { tag: "ai" } : { registration_open: true };
    state.page = 0;
    state.mode = "browse";
    return results(db, uid, state);
  }
  if (action === "filters") {
    state.mode = "browse";
    return showFilters();
  }
  if (action === "subs") {
    state.mode = "browse";
    return showSubs();
  }
  if (action === "reset") {
    Object.assign(state, emptyState());
    return showFilters();
  }
  if (action === "catalog") {
    state.mode = "browse";
    return results(db, uid, state);
  }
  if (action === "international" || action === "fsp") {
    state.query = action === "international"
      ? { category: "olympiad", olympiad_scope: "international" }
      : { category: "olympiad", tag: "fsp", sort: "start" };
    state.page = 0;
    state.mode = "browse";
    return results(db, uid, state);
  }
  if (action === "save") {
    state.mode = "name";
    return panel("Как назвать этот набор?\n" + queryLabel(state.query), [
      [btn("← Фильтры", "filters")],
    ]);
  }
  if (action === "clock") {
    state.mode = "clock";
    return panel(
      "Введите местное время и часовой пояс, например 09:30 Europe/Moscow.",
      [[btn("← Подписки", "subs")]],
    );
  }
  if (action === "daily") {
    if (!settings.enabled && !(await filters()).length)
      return panel("Для ежедневной сводки сохраните хотя бы один фильтр.", [
        [btn("⚙️ Фильтры", "filters")],
        home(),
      ]);
    settings.enabled = !settings.enabled;
    await updateSettings();
    return showSubs();
  }
  if (action) {
    const [op, arg] = action.split(":");
    state.mode = "browse";
    if (op === "category" && Object.hasOwn(sections, arg)) {
      state.query = arg === "olympiad" ? { category: arg, olympiad_scope: "domestic" } : { category: arg };
      state.page = 0;
      return results(db, uid, state);
    }
    if (op === "option" && Object.hasOwn(options, arg)) {
      const [, key, value] = options[arg];
      if (state.query[key] === value) delete state.query[key];
      else state.query[key] = value;
      state.page = 0;
      return showFilters();
    }
    if (
      op === "date" &&
      ["start_from", "deadline_to", "registration_end_to"].includes(arg)
    ) {
      state.mode = "date:" + arg;
      return panel("Введите дату в формате ГГГГ-ММ-ДД.", [
        [btn("← Фильтры", "filters")],
      ]);
    }
    if (op === "page" && /^\d{1,5}$/.test(arg)) {
      state.page = +arg;
      return results(db, uid, state);
    }
    if (op === "event" && arg) {
      const e = await db
        .prepare(`SELECT e.* FROM events e WHERE e.id=? AND ${visibleEvents}`)
        .bind(arg)
        .first();
      return e
        ? detail(e)
        : panel("Карточка больше недоступна.", [
            [btn("← Результаты", "catalog")],
            home(),
          ]);
    }
    if (["load", "delete", "scope"].includes(op)) {
      const all = await filters();
      const filter = all.find((f) => f.id === arg);
      if (!filter) return panel("Набор больше недоступен.", [home()]);
      if (op === "load") {
        state.query = JSON.parse(filter.query_json);
        state.page = 0;
        return results(db, uid, state);
      }
      if (op === "delete") {
        const selectedBefore = settings.filter_ids.length;
        await db
          .prepare("DELETE FROM saved_filters WHERE user_id=? AND id=?")
          .bind(uid, arg)
          .run();
        settings.filter_ids = settings.filter_ids.filter((id) => id !== arg);
        if (all.length === 1 || (selectedBefore && !settings.filter_ids.length))
          settings.enabled = false;
        await updateSettings();
        return showFilters();
      }
      const ids = settings.filter_ids.length
        ? [...settings.filter_ids]
        : all.map((f) => f.id);
      const selected = ids.includes(arg)
        ? ids.filter((id) => id !== arg)
        : [...ids, arg];
      if (!selected.length)
        return panel(
          "Для сводки нужен хотя бы один набор. Чтобы прекратить сообщения, выключите сводку.",
          [[btn("← Подписки", "subs")]],
        );
      settings.filter_ids = selected;
      await updateSettings();
      return showSubs();
    }
    return mainMenu();
  }
  if (!text) return mainMenu();
  if (state.mode === "name") {
    if ((await filters()).length >= 20)
      return panel(
        "Сохранено 20 наборов. Удалите один, чтобы добавить новый.",
        [[btn("Фильтры", "filters")]],
      );
    await db
      .prepare(
        "INSERT INTO saved_filters(id,user_id,name,query_json) VALUES(?,?,?,?)",
      )
      .bind(
        crypto.randomUUID(),
        uid,
        clean(text, 48),
        JSON.stringify(state.query),
      )
      .run();
    state.mode = "browse";
    return showFilters();
  }
  if (state.mode === "clock") {
    const match = text.match(/^([01]\d|2[0-3]):([0-5]\d)\s+(\S+)$/);
    if (match)
      try {
        new Intl.DateTimeFormat("en", { timeZone: match[3] });
        settings.time = match[1] + ":" + match[2];
        settings.timezone = match[3];
      } catch {
        return panel(
          "Неизвестный часовой пояс. Например: 09:30 Europe/Moscow.",
          [home()],
        );
      }
    if (!match)
      return panel(
        "Нужны время и часовой пояс. Например: 09:30 Europe/Moscow.",
        [home()],
      );
    await updateSettings();
    state.mode = "browse";
    return showSubs();
  }
  if (state.mode.startsWith("date:")) {
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(text) ||
      !Number.isFinite(Date.parse(text)) ||
      new Date(text).toISOString().slice(0, 10) !== text
    )
      return panel("Проверьте дату. Пример: 2027-02-28.", [
        [btn("← Фильтры", "filters")],
      ]);
    state.query[state.mode.slice(5)] = text;
    state.page = 0;
    state.mode = "browse";
    return showFilters();
  }
  if (text.startsWith("/")) return mainMenu();
  state.query = { ...state.query, q: clean(text, 180) };
  state.page = 0;
  state.mode = "browse";
  return results(db, uid, state);
}

export async function handleUpdate(update, env) {
  const callback = update.callback_query;
  const message = callback ? callback.message : update.message;
  const sender = callback ? callback.from : message?.from;
  if (
    message?.chat?.type !== "private" ||
    sender?.is_bot ||
    !Number.isSafeInteger(sender?.id) ||
    sender.id <= 0 ||
    sender.id !== message.chat.id
  )
    return;
  const uid = String(sender.id);
  if (callback)
    await telegram(env, "answerCallbackQuery", {
      callback_query_id: callback.id,
    }).catch(() => {});
  const db = env.DB,
    now = new Date().toISOString();
  await db
    .prepare(
      "INSERT OR IGNORE INTO users(telegram_id,created_at,updated_at) VALUES(?,?,?)",
    )
    .bind(uid, now, now)
    .run();
  const row = await db
    .prepare(
      "SELECT u.settings_json,s.state_json FROM users u LEFT JOIN chat_sessions s ON s.user_id=u.telegram_id WHERE u.telegram_id=?",
    )
    .bind(uid)
    .first();
  const state = row.state_json ? JSON.parse(row.state_json) : emptyState();
  const output = await screen(
    db,
    uid,
    state,
    JSON.parse(row.settings_json),
    callback?.data || "",
    callback ? "" : (message.text || "").trim(),
  );
  await db
    .prepare(
      "INSERT INTO chat_sessions(user_id,state_json) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET state_json=excluded.state_json",
    )
    .bind(uid, JSON.stringify(state))
    .run();
  const target = callback
    ? { chat_id: sender.id, message_id: message.message_id }
    : { chat_id: sender.id };
  await telegram(env, callback ? "editMessageText" : "sendMessage", {
    ...target,
    ...output,
    link_preview_options: { is_disabled: true },
  });
}

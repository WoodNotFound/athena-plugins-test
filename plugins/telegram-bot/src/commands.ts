/**
 * The bot's command menu: Telegram keeps one per language and shows a client
 * the one for its language, else the default (English).
 */
export interface TelegramCommandMenu {
  /** Absent: the default menu. */
  languageCode?: string;
  commands: Array<{ command: string; description: string }>;
}

export function telegramCommandMenus(): TelegramCommandMenu[] {
  return [
    {
      commands: [
        { command: "stop", description: "Stop what this chat started" },
        { command: "help", description: "How this bot works" },
      ],
    },
    {
      languageCode: "zh",
      commands: [
        { command: "stop", description: "停下这个对话里开始的事" },
        { command: "help", description: "这个机器人怎么用" },
      ],
    },
  ];
}

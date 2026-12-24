/**
 * The Slack app manifest the settings page offers for copy-paste ("Create
 * New App" → "From a manifest"), as an agent (`features.agent_view`, Slack's
 * agent messaging experience since 2026): each owner message opens a session
 * thread with Slack's "Working…" and stop button (`agent_session_stopped`),
 * replies stream natively, and the app sits in Slack's agent surfaces. It asks
 * for what this channel uses and nothing more: the DM (App Home's Messages
 * tab, writable), buttons (interactivity), files both ways, and Socket Mode,
 * so Slack never needs to reach this machine.
 *
 * `slackSetup` makes it one person's own, so that each person in a workspace
 * can have their own Athena. Slack takes no icon in a manifest: the person
 * uploads one.
 *
 * Shaped after dsh-im's `src/channels/slack/manifest.mjs` (MIT,
 * xmanrui/dsh-im at 0694642), without its channel and mention events.
 */
import { localizedText } from "@phi-ai/athena-plugin-sdk/athena-plugin";

export const SLACK_MANIFEST = {
  _metadata: { major_version: 1, minor_version: 1 },
  display_information: {
    name: "Athena",
    description: "Your own Athena desk, in Slack. Only you can use it.",
    background_color: "#1f2328",
  },
  features: {
    app_home: {
      home_tab_enabled: false,
      messages_tab_enabled: true,
      messages_tab_read_only_enabled: false,
      // Athena's Tasks are in Athena, not in Slack's tasks tab.
      agent_tasks_enabled: false,
    },
    agent_view: {
      agent_description:
        "Your Athena desk: ask anything, send pictures, files or voice notes, and get its answers and Task results here. It answers only the person who paired it.",
      suggested_prompts: [
        {
          title: "What's on my desk?",
          message: "What is going on on my desk right now?",
        },
        {
          title: "Summarize a file",
          message: "I'll send you a file; summarize it for me.",
        },
      ],
    },
    // Slack allows only a-z, 0-9, "-", "_" and "." here (80 at most).
    bot_user: { display_name: "athena", always_online: true },
  },
  oauth_config: {
    scopes: {
      bot: [
        "assistant:write",
        "chat:write",
        "im:history",
        "im:read",
        "im:write",
        "files:read",
        "files:write",
        "users:read",
        // Finding the person by the email they give, to write to them first.
        "users:read.email",
      ],
    },
  },
  settings: {
    event_subscriptions: {
      bot_events: ["message.im", "app_home_opened", "agent_session_stopped"],
    },
    interactivity: { is_enabled: true },
    org_deploy_enabled: false,
    socket_mode_enabled: true,
    token_rotation_enabled: false,
  },
} as const;

/** What people see of the app in Slack. */
const TEXTS = {
  app: {
    en: "Your own assistant's Desk, in Slack. Only you can use it.",
    zh_CN: "你自己的助手工作台，搬进了 Slack。只有你能用。",
  },
  agent: {
    en: "Your assistant's Desk: ask anything, send pictures, files or voice notes, and get its answers and Task results here. It answers only the person who paired it.",
    zh_CN:
      "你的助手工作台：随便问，发图片、文件或语音都行，它的回复和 Task 结果也会发到这里。它只回复完成配对的那个人。",
  },
  deskTitle: {
    en: "What's on my desk?",
    zh_CN: "我的主聊天里有什么？",
  },
  desk: {
    en: "What is going on on my desk right now?",
    zh_CN: "我的主聊天现在有哪些事？",
  },
  fileTitle: {
    en: "Summarize a file",
    zh_CN: "总结一个文件",
  },
  file: {
    en: "I'll send you a file; summarize it for me.",
    zh_CN: "我发你一个文件，帮我总结一下。",
  },
};

/** The longest app name Slack takes. */
const APP_NAME_MAX = 35;

/** The bot's name in the characters Slack allows for it. */
export function slackDisplayName(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "")
    .slice(0, 80)
    .replace(/[-._]+$/g, "");
  return slug || "athena";
}

/** The manifest of one person's own app, as the text they paste into Slack. */
export function slackSetup(input: { name: string; color: string; language: string }): string {
  const say = (key: keyof typeof TEXTS) => localizedText(TEXTS[key], input.language);
  const { display_information, features, ...rest } = SLACK_MANIFEST;
  const manifest = {
    ...rest,
    display_information: {
      name:
        Array.from(input.name.trim()).slice(0, APP_NAME_MAX).join("") || display_information.name,
      description: say("app"),
      background_color: /^#[0-9a-f]{6}$/i.test(input.color)
        ? input.color
        : display_information.background_color,
    },
    features: {
      ...features,
      agent_view: {
        agent_description: say("agent"),
        suggested_prompts: [
          { title: say("deskTitle"), message: say("desk") },
          { title: say("fileTitle"), message: say("file") },
        ],
      },
      bot_user: {
        ...features.bot_user,
        display_name: slackDisplayName(input.name),
      },
    },
  };
  return JSON.stringify(manifest, null, 2);
}

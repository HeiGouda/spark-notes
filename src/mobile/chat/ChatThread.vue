<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useChatWindow } from "../../lib/chatWindow";
import Icon from "../Icon.vue";
import { formatTokens, modelLabel } from "../../lib/aiModels";
import { presetOf } from "../../lib/ai";
import { renderMarkdown } from "../../lib/markdown";
import type { ChatMsg } from "../../lib/chat";
import { useMobileAi } from "../ai";
import { useMobileChat } from "../chat";
import { copyPlainText } from "../clipboard";
import { toast } from "../nav";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ history: []; fresh: [] }>();

const ai = useMobileAi();
const chat = useMobileChat();
const thread = ref<HTMLElement | null>(null);
const box = ref<HTMLTextAreaElement | null>(null);
const picking = ref(false);

const messages = computed(() => chat.current?.messages ?? []);
const { first, shown, earlier } = useChatWindow(thread, messages, () => chat.current?.id);

/** 更早的消息未发送时，分隔线画在第一条会发送的消息前面 */
const dividerAt = computed(() => {
  const p = chat.plan;
  if (!p.omitted) return -1;
  const first = p.included[0];
  const i = first ? messages.value.findIndex((m) => m.id === first.id) : messages.value.length;
  return i < 0 ? -1 : i;
});

const meter = computed(() => {
  const used = chat.plan.tokens;
  const full = chat.plan.omitted > 0 || used >= chat.budget;
  return {
    fill: Math.min(100, (used / Math.max(chat.budget, 1)) * 100),
    full,
    text: `上下文 约 ${formatTokens(used)} / ${formatTokens(chat.context.tokens)}${full ? " · 更早的消息不再发送" : ""}`,
  };
});

const canSend = computed(() => !!chat.draft.trim() && !chat.running);

const rendered = new Map<string, { src: string; html: string }>();
function messageHtml(m: ChatMsg): string {
  const hit = rendered.get(m.id);
  if (hit?.src === m.content) return hit.html;
  const html = renderMarkdown(m.content);
  rendered.set(m.id, { src: m.content, html });
  return html;
}

let follow = true;
function onScroll() {
  const el = thread.value;
  if (el) follow = el.scrollHeight - el.clientHeight - el.scrollTop < 48;
}

async function stickToBottom() {
  await nextTick();
  const el = thread.value;
  if (el) el.scrollTop = el.scrollHeight;
}

watch(() => chat.current?.id, () => {
  follow = true;
  rendered.clear();
  void stickToBottom();
});
watch(() => messages.value[messages.value.length - 1]?.content, () => {
  if (follow) void stickToBottom();
});
watch(() => props.open, (on) => {
  if (on) {
    follow = true;
    void stickToBottom();
  }
});

function grow() {
  const el = box.value;
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
}
watch(() => chat.draft, () => nextTick(grow));

async function copy(m: ChatMsg) {
  const copied = await copyPlainText(m.content);
  toast(copied.ok ? "已复制" : `复制失败：${copied.reason}`);
}

async function send() {
  if (!canSend.value) return;
  follow = true;
  try {
    await chat.send();
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  }
}

function pick(id: string) {
  chat.setModel(id);
  picking.value = false;
}
</script>

<template>
  <div class="chat">
    <div class="chat-head">
      <button class="ib" title="历史对话" @click="emit('history')"><Icon name="menu" /></button>
      <b class="chat-title">{{ chat.current?.title || "新对话" }}</b>
      <button class="ib" title="新对话" @click="emit('fresh')"><Icon name="pen" /></button>
      <slot name="extra"></slot>
    </div>
    <div ref="thread" class="chat-thread" @scroll.passive="onScroll">
      <div v-if="!messages.length" class="chat-empty">
        <span class="mark"><Icon name="spark" :size="26" /></span>
        <p>有什么想问的？</p>
      </div>
      <button v-if="first" type="button" class="thread-earlier" @click="earlier">查看更早的消息（还剩 {{ first }} 条）</button>
      <template v-for="{ m, i } in shown" :key="m.id">
        <div v-if="i === dividerAt" class="chat-div">更早的 {{ chat.plan.omitted }} 条消息未发送给 AI</div>
        <div class="bubble" :class="m.role">
          <div v-if="m.role === 'assistant'" class="byline"><span><Icon name="spark" :size="19" /></span>Spark 助手</div>
          <div v-if="m.role === 'assistant'" class="md" v-html="messageHtml(m)"></div>
          <div v-else class="plain">{{ m.content }}</div>
          <div v-if="m.role === 'assistant' && !m.content && !m.error && chat.running && i === messages.length - 1" class="typing"><i></i><i></i><i></i></div>
          <p v-if="m.error" class="err">{{ m.error }}</p>
          <div v-if="m.role === 'assistant' && (m.content || m.error)" class="ops">
            <button title="复制" aria-label="复制" @click="copy(m)"><Icon name="copy" :size="19" /></button>
            <button v-if="i === messages.length - 1 && !chat.running" title="重新生成" aria-label="重新生成" @click="chat.regenerate()"><Icon name="sync" :size="19" /></button>
            <span v-if="m.model" class="who">{{ m.model }}</span>
          </div>
        </div>
      </template>
    </div>
    <div class="composer">
      <textarea ref="box" v-model="chat.draft" rows="1" placeholder="输入消息…" aria-label="输入消息" @input="grow"></textarea>
      <div class="ctl">
        <button class="model-chip" :disabled="!ai.models.length" @click="picking = true">
          <span>{{ chat.model ? modelLabel(chat.model) : "还没有模型" }}</span><Icon name="down" :size="16" />
        </button>
        <span class="grow"></span>
        <button v-if="chat.running" class="send" title="停止" @click="chat.stop()"><Icon name="stop" :size="20" /></button>
        <button v-else class="send" :class="{ off: !canSend }" :disabled="!canSend" title="发送" @click="send"><Icon name="up" :size="20" /></button>
      </div>
      <div class="use" :class="{ full: meter.full }">
        <span class="meter"><i :style="{ width: meter.fill + '%' }"></i></span>{{ meter.text }}
      </div>
    </div>
    <div v-if="picking" class="m-ovl">
      <div class="mask" @click="picking = false"></div>
      <div class="sheet">
        <div class="grab"></div>
        <h2>选择模型</h2>
        <button v-for="m in ai.models" :key="m.id" class="row" @click="pick(m.id)">
          <span class="main">
            <div class="name">{{ modelLabel(m) }}</div>
            <div class="sub">{{ presetOf(m.provider).label }} · 上下文 {{ formatTokens(ai.contextOf(m).tokens) }}</div>
          </span>
          <Icon v-if="m.id === chat.model?.id" name="check" :size="18" />
        </button>
      </div>
    </div>
  </div>
</template>

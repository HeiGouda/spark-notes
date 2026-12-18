<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { editorViewCtx, parserCtx } from "@milkdown/kit/core";
import { Slice } from "@milkdown/kit/prose/model";
import { useEditorStore } from "../stores/editor";
import { convert, modes, type Mode } from "./paste";

const emit = defineEmits(["close"]);
const store = useEditorStore();
const editor = store.editor;
const mode = ref<Mode>("纯文本"),
  input = ref(""),
  source = ref(""),
  error = ref("");
const result = computed(() => convert(input.value, mode.value, source.value));
let html = "";
onMounted(async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (!input.value) input.value = text;
  } catch {
    error.value = "无法读取剪贴板，请在下方手动粘贴。";
  }
});
function paste(e: ClipboardEvent) {
  html = e.clipboardData?.getData("text/html") ?? "";
  if (html && mode.value === "原格式") {
    e.preventDefault();
    input.value = e.clipboardData?.getData("text/plain") ?? "";
  }
  error.value = "";
}
async function insert() {
  try {
    if (mode.value === "原格式" && !html) {
      try {
        for (const item of await navigator.clipboard.read()) {
          if (
            item.types.includes("text/html") &&
            item.types.includes("text/plain") &&
            (await (await item.getType("text/plain")).text()) === input.value
          )
            html = await (await item.getType("text/html")).text();
        }
      } catch {
        /* 手动粘贴可用 */
      }
      if (!html) throw Error("请选择原格式后，在输入框内重新粘贴富文本。");
    }
    if (!editor || editor !== store.editor) throw Error("请重新打开目标笔记");
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const value = result.value;
      if (mode.value === "原格式") {
        if (!view.pasteHTML(html)) throw Error("无法保留格式，请试试纯文本");
      } else if (
        view.state.selection.$from.parent.type.spec.code ||
        (!value.includes("\n") &&
          !["Markdown", "引用", "链接", "列表"].includes(mode.value))
      ) {
        view.dispatch(view.state.tr.insertText(value).scrollIntoView());
      } else {
        const doc = [
          "Markdown",
          "引用",
          "代码块",
          "表格",
          "列表",
          "链接",
        ].includes(mode.value)
          ? ctx.get(parserCtx)(value)
          : view.state.schema.nodes.doc.create(
              null,
              value
                .split("\n")
                .map((line) =>
                  view.state.schema.nodes.paragraph.create(
                    null,
                    line ? view.state.schema.text(line) : null,
                  ),
                ),
            );
        if (!doc?.content.size) throw Error("没有可插入的内容");
        const slice =
          doc.firstChild?.type.name === "paragraph" &&
          doc.lastChild?.type.name === "paragraph"
            ? new Slice(doc.content, 1, 1)
            : new Slice(doc.content, 0, 0);
        view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView());
      }
      emit("close");
      requestAnimationFrame(() => view.focus());
    });
  } catch (e) {
    error.value = String(e);
  }
}
</script>
<template>
  <div class="tool-stack">
    <div class="tool-row">
      <button
        v-for="m in modes"
        :key="m"
        :class="{ chosen: mode === m }"
        @click="mode = m"
      >
        {{ m }}
      </button>
    </div>
    <small>{{
      mode === "表格"
        ? "从 Excel 复制，列以制表符分隔，首行为表头"
        : mode === "原格式"
          ? "保留编辑器支持的富文本格式，以下显示文字内容"
          : "剪贴板内容 · 可编辑"
    }}</small>
    <textarea
      v-model="input"
      autofocus
      rows="6"
      placeholder="在这里粘贴内容"
      @input="html = ''"
      @paste="paste"
    />
    <input
      v-if="mode === '附来源'"
      v-model="source"
      placeholder="填写来源网址或书名"
    />
    <template v-if="result !== input"
      ><small>插入预览 · 文本 / Markdown</small
      ><textarea readonly :value="result" rows="5" />
    </template>
    <small v-if="error">{{ error }}</small>
    <div class="tool-row">
      <button
        class="chosen"
        :disabled="!input || !result || (mode === '附来源' && !source.trim())"
        @click="insert"
      >
        插入笔记</button
      ><button @click="emit('close')">取消</button>
    </div>
  </div>
</template>

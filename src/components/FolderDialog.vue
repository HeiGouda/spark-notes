<script setup lang="ts">
import { onMounted, ref } from "vue";
import type { TreeNode } from "../lib/api";
import { defaultStyle, folderColors, folderIcons, styleOf } from "../lib/folderStyle";
import { useVaultStore } from "../stores/vault";
import FolderStamp from "./FolderStamp.vue";
import Icon from "./Icon.vue";

const props = defineProps<{ node: TreeNode }>();
const emit = defineEmits<{ close: [] }>();
const vault = useVaultStore();
const dialog = ref<HTMLDialogElement>();
const draft = ref({ ...styleOf(vault.folderStyles, props.node.path) });
const reset = ref(false);
onMounted(() => dialog.value?.showModal());

function save() {
  if (vault.node(props.node.path)?.isDir) void vault.setFolderStyle(props.node.path, reset.value ? null : draft.value);
  emit("close");
}
</script>

<template>
  <dialog ref="dialog" class="folder-dialog" closedby="any" aria-label="文件夹外观" @cancel.prevent="emit('close')" @click.self="emit('close')">
    <header>文件夹外观<button class="btn" title="关闭" @click="emit('close')"><Icon name="close" /></button></header>
    <section>
      <div class="preview"><FolderStamp :appearance="draft" /><strong>{{ node.name }}</strong><small>{{ vault.name }}</small></div>
      <p>图标</p>
      <div class="choices">
        <button v-for="(label, icon) in folderIcons" :key="icon" :aria-pressed="draft.icon === icon" :title="label" @click="draft.icon = icon; reset = false"><Icon :name="icon" /></button>
      </div>
      <p>图标颜色</p>
      <div class="colors">
        <button v-for="(label, i) in folderColors" :key="i" :data-color="i" :title="label" :aria-pressed="draft.color === i" @click="draft.color = i; reset = false">
          <Icon v-if="draft.color === i" name="check" />
        </button>
      </div>
    </section>
    <footer>
      <button class="plain-btn" @click="draft = defaultStyle(node.name); reset = true">恢复默认</button>
      <button class="plain-btn" @click="emit('close')">取消</button>
      <button class="btn-primary" @click="save">完成</button>
    </footer>
  </dialog>
</template>

<style scoped>
.folder-dialog { width: min(504px, 94cqw); max-height: 94cqh; margin: auto; color: var(--ink); background: var(--paper); border: 0; border-radius: 17px; box-shadow: var(--shadow); font-size: 14px }
.folder-dialog::backdrop { background: rgb(22 23 28 / 32%) }
header, footer, .preview, .colors { display: flex; align-items: center; gap: 12px }
header { height: 65px; padding: 0 23px 0 27px; justify-content: space-between; font-size: 19px; font-weight: 650; border-bottom: 1px solid var(--line) }
section { padding: 23px 27px 26px }
.preview { gap: 17px; font-size: 16px }
small, strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
small { margin-left: auto }
small, p { font-size: 12.5px; color: var(--muted) }
p { margin: 20px 0 10px; line-height: 1.55 }
.choices { display: grid; grid-template-columns: repeat(8, minmax(0,1fr)); gap: 8px }
.choices button { cursor: pointer; height: 43px; border-radius: 8px; color: var(--ink-2); border: 1px solid var(--line); background: transparent; display: grid; place-items: center }
.choices button:hover, .choices button[aria-pressed=true] { color: var(--accent); background: var(--hover); border-color: var(--accent) }
.choices .ico { width: 22px; height: 22px }
.colors button { width: 30px; height: 30px; border: none; border-radius: 50%; background: var(--tone); color: #fff; display: grid; place-items: center; cursor: pointer }
footer { border-top: 1px solid var(--line); padding: 16px 26px }
footer button { font-size: 14px; border-radius: 8px; height: 37px; padding-inline: 16px }
footer button:first-child { margin-right: auto; border-color: transparent; color: var(--accent); padding-inline: 4px }
@container desktop (max-width: 460px) { .choices { grid-template-columns: repeat(4, 1fr) } }
</style>

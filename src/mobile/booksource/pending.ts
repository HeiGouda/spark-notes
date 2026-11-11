import { ref } from "vue";
import type { ImportItem } from "./importer";

/** 解析好、还没确认的书源。放在模块级，页面之间不用传参 */
export const pendingItems = ref<ImportItem[]>([]);

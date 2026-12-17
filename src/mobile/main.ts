import "./polyfills";
import { createApp } from "vue";
import { createPinia } from "pinia";
import "katex/dist/katex.min.css";
import "../styles/tokens.css";
import "../styles/diagram.css";
import "./mobile.css";
import "./pine.css";
import App from "./App.vue";
import { installBackButton } from "./nav";
import { installKeyboardInset } from "./keyboard";

installKeyboardInset();
installBackButton();
createApp(App).use(createPinia()).mount("#app");

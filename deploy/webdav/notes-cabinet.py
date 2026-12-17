#!/usr/bin/env python3
"""浏览器里的笔记柜。只管理 /var/www/webdav，不代替 WebDAV 同步。

同一地址下，spark/ 的每个子目录是一个库。库内删除移入该库的 .spark-trash。
账号和 WebDAV 共用 /var/lib/notes-cabinet/webdav.passwd。
浏览器打开时用登录页；不接受 HTML 的请求仍返回 401。
"""

import base64
import hashlib
import hmac
import html
import json
import os
import re
import secrets
import shutil
import subprocess
import time
from datetime import date, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlparse

ROOT = Path("/var/www/webdav").resolve()
PASSWD = "/var/lib/notes-cabinet/webdav.passwd"
HOST = "127.0.0.1"
PORT = 8083
PREFIX = "/files"
PREVIEW_LIMIT = 200_000
SPARK = "spark"
BOOKS = "spark-books"
ROOT_LIB = "."
TRASH = ".spark-trash"
DEFAULT_TRASH_DAYS = 30
DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TIME_RE = re.compile(r"^\d{6}(?:-\d+)?$")

# 旧的单文件部署没有插画时继续使用内嵌的山水图。
PINE_ART = Path(__file__).with_name("pine-lake.png")
STYLE = r"""
*{box-sizing:border-box}
:root{--accent:#25272a;--action:#242528;--ink:#212226;--text:#34363b;--muted:#686b74;--gray:#83868f;--line:#e8e9ed;--tint:#f2f3f5;--side:#fafafb;--focused:#e8e9ec;--edge:#dadce2;--danger:#ae493c;--gap:clamp(23px,2.35vw,48px);--sidebar:clamp(218px,17.64vw,280px);--height:75px;--ui:"Segoe UI Variable Text","Segoe UI","Noto Sans SC","Microsoft YaHei UI",sans-serif;--shadow:0 14px 40px #18191d1c,0 2px 7px #18191d0b}
body{background:#ffffff;margin:0;color:var(--ink);font:14px/1.55 var(--ui);text-rendering:optimizeLegibility;-webkit-font-smoothing:antialiased}
h1,h2,h3,p,ul,figure,pre{margin:0}
button,input{border:0;min-width:0;font:inherit;background:none;color:inherit;padding:0}
button{display:inline-flex;align-items:center;justify-content:center;gap:8px;user-select:none;cursor:pointer;border-radius:8px;line-height:1.45;text-align:left;transition:background .12s,color .12s;overflow-wrap:anywhere}
button:hover{background:#f2f3f5;color:var(--accent)}
button:disabled{background:none;opacity:.45;cursor:default}
button:focus-visible,a:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
input{outline:none;caret-color:var(--accent)}
button svg{pointer-events:none}
[hidden]{display:none!important}
.i{display:block;width:var(--z,19px);height:var(--z,19px);fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round;flex:none}
.ic{width:34px;height:34px;flex:none;color:var(--muted)}
.ic.current,.current{color:var(--accent)}
.go{height:39px;padding:0 16px;white-space:nowrap;font-weight:540;font-size:14px;--z:18px}
.go.primary{color:#fff;background:var(--action);box-shadow:0 2px 4px #25272a16}
.go.primary:hover{background:#3e4046;color:white}
.go.line{background:white;border:1px solid var(--edge);color:var(--text)}
.go.line:hover{background:#f2f3f5;color:var(--accent);border-color:#babdc6}
.danger,.go.line.danger{color:var(--danger)}button.danger:hover{background:#fff1f2;color:var(--danger)}
.go.red{background:#c6373a;color:white}
.flex{display:flex;align-items:center}
.grow{flex:1;min-width:0}
.ell{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.blue{color:var(--accent)}
#frame{height:100dvh;display:flex;position:relative}
#side{background:var(--side);flex:none;width:var(--sidebar);display:flex;flex-direction:column;position:relative;border-right:1px solid var(--edge)}
.branding{flex:none;height:var(--height);display:flex;align-items:center;gap:11px;padding:0 20px}
.branding div{display:flex;gap:9px;align-items:baseline;white-space:nowrap}
.branding b{font-size:23px;letter-spacing:-.75px;font-weight:730}
.branding span{font-size:17px;letter-spacing:.2px;font-weight:650}
.mark{width:33px;height:33px;flex:none}
#rail{padding:0 16px 10px;position:relative;z-index:1;overflow:auto;scrollbar-width:thin}
#rail h2{font-size:12.5px;color:var(--muted);font-weight:530;padding:0 13px;margin:23px 0 12px;line-height:20px}
#rail .sect{margin:24px 11px 0;border-top:1px solid var(--edge)}
.drawer{padding:11px 14px;gap:13px;width:100%;min-height:46px;justify-content:start;--z:21px;color:var(--text);font-weight:470;font-size:14.8px;margin-bottom:4px;border-radius:9px}
.drawer .i{color:#34363b}
.drawer span:first-of-type{overflow-wrap:anywhere}
.drawer.active{background:var(--focused);color:var(--accent);font-weight:610}
.drawer:is(.active,:hover) .i{color:var(--accent)}
.drawer.active .i{stroke-width:1.9}
.badge{min-width:21px;height:21px;padding:1px 6px;background:#f2f3f5;border-radius:7px;color:#34363b;display:grid;place-items:center;font:520 12px var(--ui);flex:none}
.active .badge{background:#ffffff;color:var(--accent)}
.sky{flex:none;width:100%;height:min(22vh,calc(.77 * var(--sidebar)));margin-top:auto;pointer-events:none;display:flex;align-items:end}
.sky svg{display:block;width:100%;height:100%}
#profile{min-height:62px;flex:none;margin:0 17px;border-top:1px solid #e8e9ed;display:flex;align-items:center}
.profile{padding:7px 4px;gap:12px;width:100%;justify-content:flex-start}
.avatar{width:37px;height:37px;background:#e8e9ec;border:1px solid #e8e9ec;color:#25272a;font-weight:630;font-size:16px;display:grid;place-items:center;border-radius:50%;flex:none}
.profile strong{display:block;font-size:14px;font-weight:600}
.profile small{display:block;font-size:12px;color:var(--muted);margin-top:2px}
.profile .i{color:var(--muted);--z:17px}
#main{min-width:0;flex:1;display:flex;flex-direction:column}
#top{height:var(--height);flex:none;border-bottom:1px solid var(--line);display:flex;align-items:center;gap:10px;padding:0 calc(var(--gap) - 7px)}
#top .ic{--z:21px;color:var(--text)}
#top .ic:hover{color:var(--accent)}
.sep{width:1px;height:20px;background:var(--line);flex:none;margin:0 7px 0 4px}
.crumbs{min-width:0;display:flex;align-items:center;gap:10px;color:var(--muted);font-size:14px}
.crumbs a{height:32px;padding:0 3px;display:block}
.crumbs .i{--z:15px;color:#9699a2}
.crumbs strong{color:var(--ink);font-weight:555}
.searchbox{height:39px;display:flex;align-items:center;gap:10px;padding:0 10px 0 13px;color:var(--muted);background:#fafafb;border:1px solid var(--line);border-radius:10px;flex:0 1 310px;min-width:210px;margin-right:8px}
.searchbox input{flex:1;font-size:13.5px;line-height:38px;color:var(--ink)}
.searchbox input::placeholder{color:#686b74}
.searchbox:focus-within{box-shadow:0 0 0 3px #24252812;border-color:#636670;background:white}
.searchbox kbd{font:12px "Segoe UI",sans-serif;border:1px solid var(--edge);border-radius:5px;padding:2px 6px;background:white;color:var(--muted);white-space:nowrap}
.searchbox .ic{display:none}
.searchbox:has(#search:not(:placeholder-shown)) kbd{display:none}
.searchbox:has(#search:not(:placeholder-shown)) .ic{display:flex}
#workspace{display:flex;min-height:0;flex:1;position:relative}
#list{flex:1;min-width:0;overflow:auto;scrollbar-width:thin;padding:29px var(--gap) 14px;container-type:inline-size;scrollbar-color:#d3d5dc transparent}
.section{display:flex;align-items:center;gap:10px;min-height:36px}
.section h1,.section h2{font-size:19px;line-height:1.4;font-weight:665;letter-spacing:.1px}
.section small{color:var(--muted);font-size:14px;line-height:1;font-weight:480}
.switch{display:flex;align-items:center;padding:3px;border-radius:9px;background:#fafafb;gap:3px}
.switch button{height:28px;width:34px;--z:18px;border-radius:6px}
.switch .current{background:#fff;box-shadow:0 1px 5px #2441641a}
.toolbar{display:flex;align-items:center;gap:3px}
.toolbar .sep{margin:0 6px 0 10px}
.toolbar .ic{--z:20px}
.foldertiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:13px;margin-top:17px;margin-bottom:30px}
@container (min-width:680px){
 .foldertiles:has(>.tile:nth-child(5)){grid-template-columns:repeat(5,minmax(0,1fr))}
}
.tile{position:relative;min-width:0;display:flex;align-items:center;background:#fafafb;border:1px solid #e8e9ed;border-radius:11px;min-height:98px}
.tile:hover{border-color:#babcc3;background:var(--tint)}
.tile .dir{width:100%;align-self:stretch;display:flex;flex-direction:column;align-items:start;gap:8px;padding:14px 15px 15px;--z:39px}
.tile .dir:hover{background:transparent}
.tile .dir .grow{width:100%;display:flex;align-items:center;gap:6px;justify-content:space-between}
.tile .dir b{font-size:14.5px;font-weight:575}
.tile .dir small{color:var(--muted);font-size:12px;white-space:nowrap}
.tile .ic{position:absolute;right:7px;top:8px;--z:17px;color:#686b74}
.textbtn{display:inline-flex;align-items:center;color:var(--muted);height:34px;padding:0 5px;gap:6px;font-size:13px;--z:17px}
.textbtn .icon-down{--z:14px}
.table{margin-top:12px;position:relative}
.tr{display:grid;align-items:center;gap:12px;padding:0 15px;grid-template-columns:minmax(0,1fr) 155px 84px 36px;font-variant-numeric:tabular-nums}
.tr.th{background:#fafafb;border-radius:8px;font-size:12.8px;color:var(--muted);height:41px;margin-bottom:0;font-weight:480}
.tr.th>span:last-child{text-align:center}
.tr.item{min-height:56px;border-bottom:1px solid #e8e9ed;font-size:13.5px;color:#686b74;position:relative}
.tr.item.pickable{cursor:pointer}
.tr.item.pickable:hover{background:#f2f3f5;border-radius:8px}
.tr.item.selected,.tr.item.selected:hover{background:#f2f3f5;border-radius:9px;border-color:transparent;color:#34363b}
.tr.item:has(+.selected){border-color:transparent}
.tr .name{display:flex;align-items:center;gap:12px;font-size:14.5px;color:#212226;font-weight:470;min-width:0}
.tr a.name{justify-content:flex-start;min-height:52px}
.tr a.name:hover{color:var(--accent);background:none}
.tr.item.selected .name{color:#25272a;font-weight:595}
.tr .name .ell{min-width:0}
.tr .ic{--z:18px}
.item.selected .ic{color:var(--accent)}
.fileicon{--z:19px;flex:none;color:#25272a;display:grid;place-items:center;width:25px}
.fileicon .i{stroke-width:1.55}
.fileicon.image{color:#25272a}
.fileicon.sheet{color:#32886f}
.fileicon.doc,.fileicon.file{color:#25272a}
.fileicon.code{color:#716cc5}
.fileicon.folder3{--z:26px;width:26px}
.tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin-top:17px}
.tiles .item{display:flex;flex-direction:column;align-items:start;border-radius:12px;position:relative;border:1px solid var(--line);gap:4px;padding:17px 15px 14px}
.tiles .item.selected{background:var(--tint);border-color:#babcc3}
.tiles .name{display:flex;flex-direction:column;align-items:start;gap:10px;width:100%;font-size:14.5px;font-weight:550}
.tiles .name:hover{background:transparent}
.tiles .name .ell{max-width:100%}
.tiles .fileicon{--z:32px;width:32px}
.tiles .ic{position:absolute;top:9px;right:6px}
.tiles .meta{font-size:12px;color:var(--muted)}
.path{display:flex;align-items:center;gap:6px;font-size:12.5px;color:var(--muted);padding:17px 2px;--z:16px;overflow-wrap:anywhere}
#detail{display:flex;flex-direction:column;width:clamp(345px,28.26vw,470px);border-left:1px solid var(--line);flex:none;background:#fff}
.previewbar{display:flex;gap:20px;align-items:center;margin:0 26px;border-bottom:1px solid var(--line);height:64px;flex:none}
.tab{position:relative;height:100%;font-size:15px;font-weight:510;color:var(--muted);border-radius:0}
.tab:hover{background:none}
.tab.current{font-weight:635;color:var(--accent)}
.tab.current:after{content:"";position:absolute;border-radius:2px;left:0;right:0;height:2.5px;background:var(--action);bottom:-1px}
.previewbar .icons{display:flex;align-items:center;gap:1px}
.reader{padding:20px 25px 12px;overflow:auto;min-height:0;flex:1;scrollbar-width:thin;scrollbar-color:#d3d5dc transparent;overflow-wrap:anywhere}
.reader article{max-width:760px;margin:auto}
.reader h1{font-size:25px;font-weight:710;line-height:1.45;color:var(--ink);letter-spacing:.1px}
.docmeta{display:flex;align-items:center;gap:7px;color:var(--muted);font-size:12.5px;margin-top:10px;margin-bottom:20px;flex-wrap:wrap;--z:15px}
.docmeta .tag{border-radius:5px;background:var(--tint);font-size:12px;color:var(--accent);font-weight:500;padding:2px 8px}
.docmeta time{margin-right:6px}
.lake{background-size:cover;background-position:52% 53%;display:block;width:100%;border-radius:10px;aspect-ratio:2.56;margin-bottom:16px}
.prose{font-size:14.5px;color:var(--text);line-height:1.9}
.prose h2{margin:19px 0 7px;color:var(--ink);font-size:17.5px;line-height:1.5;font-weight:660}
.prose strong{font-weight:620;color:var(--ink)}
.prose ul{padding-left:19px;line-height:1.82}
.prose li{padding-left:1px;margin-bottom:6px}
.prose li::marker{color:var(--action)}
.prose .task{display:flex;align-items:baseline;gap:9px;margin-top:5px}
.prose .box{border:1.3px solid #a1a4ad;border-radius:4px;display:inline-flex;align-items:center;justify-content:center;position:relative;top:.16em;flex:none;width:1.05em;height:1.05em;--z:1em}
.prose .done .box{color:white;background:var(--action);border-color:var(--action)}
.prose .done .i{stroke-width:2.4}
.prose .done span:last-child{text-decoration:line-through;color:var(--muted)}
.prose a{color:var(--accent);text-decoration:none}
.prose blockquote{background:var(--side);padding:10px 13px;margin:14px 0;border-left:3px solid #70737b}
.reader pre{white-space:pre-wrap;overflow-wrap:anywhere;color:var(--text);font:14px/1.85 Consolas,"Microsoft YaHei",monospace}
.previewfooter{flex:none;display:flex;align-items:center;border-top:1px solid var(--line);padding:18px 26px;gap:12px}
.previewfooter .go{height:40px}
.previewfooter .ic{width:40px;height:40px;border:1px solid var(--edge)}
.expanded #list{display:none}
.expanded #detail{width:100%;border-left:none}
.expanded .previewbar,.expanded .previewfooter{margin:0 auto;padding-inline:0;width:min(calc(100% - 60px),760px)}
.expanded .reader{padding-top:35px}
.expanded .prose{font-size:16.5px}.expanded .prose h2{font-size:21px}.expanded .reader h1{font-size:32px}
.expanded .lake{aspect-ratio:4}
.empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;min-height:280px;color:var(--muted);--z:34px;font-size:14px;text-align:center}
.empty strong{color:var(--ink);font-weight:580;font-size:16px}
.empty .i{color:var(--accent)}


.crumbs strong:first-child{font-weight:450;color:var(--muted)}
#side[hidden]+#shade+main #top .ic:first-child{color:var(--accent)}
.heading{display:flex;align-items:center;gap:11px;flex-wrap:wrap;margin:2px 0 26px}
.heading>div{flex:1;min-width:175px}
.heading h1{font-size:26px;font-weight:690;line-height:1.4}
.heading p{margin-top:7px;color:var(--muted);font-size:13.5px}
.heading .go{padding:0 17px}
.notice{display:flex;align-items:center;gap:8px;color:var(--muted);font-size:13.5px;margin:23px 0;line-height:1.8;--z:18px}
.notice.alert{color:#9c551d;background:#fff6e6;border:1px solid #fbe8c4;padding:13px 17px;border-radius:10px}
.wide .tr{padding:0 20px;gap:17px}
.wide .th{height:45px}
.wide .tr.item{min-height:74px}
.wide .ops{display:flex;align-items:center;justify-content:flex-end;gap:12px;white-space:nowrap}
.wide .th>span:last-child{text-align:right;padding-right:16px}


.ops .ic{padding:0!important}
.shelf .tr{grid-template-columns:minmax(170px,1fr) 12% 14% 19% 135px}
.shelf .item.tr{min-height:94px}
.shelf .name{gap:16px;font-size:15px;font-weight:520}
.cover{display:flex;flex-direction:column;align-items:center;justify-content:flex-start;width:50px;height:70px;background-size:304% 202%;box-shadow:0 2px 4px #1639671a,inset 0 0 0 1px #152e5c12;position:relative;flex:none;border-radius:2px 5px 5px 2px;padding:10px 0 0 2px;font:700 8px/1.3 "Noto Serif SC",SimSun,serif;letter-spacing:.3px}
.cover:before{content:"";position:absolute;inset:0;background:linear-gradient(to right,#1728452e,transparent 4%,#19223916 5%,#ffffff40 6%,transparent 9%);border-radius:inherit}
.type{font:520 12px var(--ui);letter-spacing:.25px;color:var(--muted);padding:3px 9px;background:#f1f5fb;border-radius:6px;justify-self:start}
.bin .tr{grid-template-columns:minmax(0,1fr) 18% 14% 13% 168px}
.bin .addr{overflow-wrap:anywhere}
.bin .soon{color:#a55b18}
.others .tr{grid-template-columns:minmax(120px,1fr) 24% 15% 140px}
.accounts .tr{grid-template-columns:minmax(120px,1fr) 34% 200px}
.tr .flag{font-size:12px;font-weight:540;background:var(--tint);color:var(--accent);padding:2px 8px;border-radius:5px}
#menu{position:fixed;width:196px;border:1px solid var(--line);border-radius:12px;background:white;padding:6px;box-shadow:var(--shadow);z-index:20;max-height:calc(100dvh - 20px);overflow-y:auto}
#gate{min-height:100dvh;background:var(--side);display:flex;align-items:center;justify-content:center;padding:25px}
.entry{background:#fff;box-shadow:0 18px 70px #29589414;display:grid;grid-template-columns:1.145fr 1fr;width:min(100%,956px);border:1px solid #e8e9ed;border-radius:24px;overflow:clip}
.entry .lake{margin:0;aspect-ratio:auto;border-radius:0;position:relative;background-position:66% center;display:flex;align-items:start}
.entry .lake:before{content:"";position:absolute;inset:0;background:linear-gradient(#f3faffb0,transparent 42%)}
.entry .branding{z-index:1;position:relative;height:100px;padding-left:32px}
.entry section{padding:82px 56px}
.entry h1{font-size:29px;font-weight:710}
.entry p{color:var(--muted);margin:8px 0 25px}
.entry section small{display:block;color:var(--muted);font-size:12.5px;line-height:1.7;margin-top:16px;text-align:center}
.field{display:grid;font-size:13.5px;gap:7px;margin:14px 0;color:var(--text)}
.field span{display:flex;align-items:center;gap:10px;border:1px solid var(--edge);border-radius:8px;height:43px;color:var(--muted);padding:0 13px;background:#fafafb}
.entry .go{width:100%;height:44px;margin-top:12px}
@media(min-width:801px){#frame.compact #side{display:none}}
@media(max-height:780px){.sky{height:136px}#rail h2{margin-top:16px}#rail .sect{margin-top:16px}.drawer{margin-bottom:2px;min-height:43px}}
@media(max-height:690px){.sky{display:none}#profile{margin-top:auto}}
@media(max-width:1350px),(max-height:845px){
 :root{--height:66px;--gap:25px}#list{padding-top:22px}.foldertiles{gap:10px;margin:14px 0 23px}.tile{min-height:88px}.tile .dir{padding:12px;--z:34px;gap:7px}
 .tr.item{min-height:52px}.item a.name{min-height:49px}.table{margin-top:10px}.tr.th{height:39px}.previewbar{margin-inline:22px;height:59px}
 .reader{padding:18px 22px 12px}.previewfooter{padding:15px 22px}.reader h1{font-size:23.5px}
 .docmeta{margin:8px 0 15px}.prose{font-size:14px;line-height:1.78}.prose h2{margin:14px 0 6px}.prose li{margin-bottom:5px}.lake{margin-bottom:13px;aspect-ratio:2.75}
 .shelf .item.tr{min-height:84px}.heading{margin-bottom:21px}.heading h1{font-size:24px}.wide .tr{padding:0 15px;gap:10px}
}
@media(max-width:1150px){
 :root{--sidebar:213px;--gap:22px;--height:62px}
 .branding{padding-left:18px;gap:9px}.branding b{font-size:21px}.branding span{font-size:16px}#rail{padding:0 12px 10px}.drawer{font-size:14.5px}
 #detail{position:absolute;right:0;top:0;bottom:0;width:min(455px,87vw);z-index:3;box-shadow:-10px 5px 34px #1c416322}
 .expanded #detail{position:static;box-shadow:none}
 .searchbox{flex-basis:250px}.crumbs{gap:6px}#top{gap:6px}
}
@container (max-width:660px){
 .tr{grid-template-columns:minmax(0,1fr) 127px 71px 34px;gap:8px;padding-inline:11px}
 .tile .dir .grow{gap:3px}.tile .dir b{font-size:13.5px}.tile .dir small{font-size:11px}
 .tile .dir{padding-inline:10px}.foldertiles{gap:9px}
 .tiles{grid-template-columns:repeat(2,minmax(0,1fr))}
 .bin .tr,.accounts .tr,.others .tr,.shelf .tr{grid-template-columns:minmax(0,1fr) auto;gap:4px 12px;padding:10px 5px}
 .wide .tr.th{display:none}.wide .tr .name{grid-column:1}.wide .tr .ops{grid-column:2;grid-row:1/5;gap:4px;flex-wrap:wrap;max-width:140px;justify-content:flex-end}
 .wide .tr .attr,.wide .tr .addr,.wide .tr .type{font-size:12px;grid-column:1}.cover{width:40px;height:56px;font-size:7px}
}
@container (max-width:545px){
 .foldertiles{grid-template-columns:repeat(2,minmax(0,1fr))}
 .tr{grid-template-columns:minmax(0,1fr) 122px 30px}
 .tr .size{display:none}
 .section{flex-wrap:wrap;gap:7px}
}
@container (max-width:450px){
 .section h2{font-size:17px}.table:not(.wide) .th{display:none}
 .table:not(.wide) .item{grid-template-columns:minmax(0,1fr) 36px;min-height:71px;gap:0;padding:8px 9px}
 .tr a.name{min-height:32px}.tr .meta{grid-column:1;margin-left:37px;font-size:12px}
 .tr.item .ic{grid-column:2;grid-row:1 / 3}.wide .tr .ops{max-width:100px}
 .tiles{gap:9px}.tiles .item{padding:12px}.tile .dir{padding-bottom:13px}
 .toolbar .sep{margin-inline:4px}.toolbar .switch button{width:28px}
}
@media(max-width:800px){
 :root{--sidebar:min(78vw,260px);--gap:17px}
 #side{position:absolute;inset:0 auto 0 0;z-index:11;display:none;box-shadow:var(--shadow)}
 #frame.showNav #side{display:flex}
 #frame.showNav #shade{display:block!important;position:absolute;inset:0;background:#14284855;z-index:10}
 #top .sep{margin-inline:0 3px}
 #top{flex-wrap:wrap;gap:6px;height:auto;padding:10px 12px}
 .crumbs{max-width:calc(100% - 146px);font-size:13px}
 .searchbox{order:3;flex:1 1 100%;margin:0 3px 1px}
 .heading>div{flex-basis:100%}.heading h1{font-size:22px}.heading{margin-bottom:15px}
 #detail{width:100%;box-shadow:none;border:0}
 .entry{grid-template-columns:1fr;max-width:420px}.entry .lake{height:160px;background-position:center}.entry .branding{padding-left:20px;height:60px}.entry section{padding:26px 24px}
 #gate{padding:17px}.previewbar{margin-inline:18px}
}
@media(max-width:430px){#list{padding-top:17px}.docmeta{gap:5px}.reader{padding-inline:18px}.heading .go{padding:0 12px}.ic[data-action=help]{display:none}.crumbs{max-width:calc(100% - 98px)}.previewbar .icons .ic:first-child{display:none}}


.wide .ops .ic.danger-hover{color:var(--muted)}
.ic.danger-hover:hover,.wide .ops .ic.danger-hover:hover{color:#bf3b45;background:#fff0f0}
.crumbs strong,.crumbs a{max-width:260px}
@media(max-height:820px){.sky{height:clamp(80px,calc(100vh - 617px),149px)}#rail h2{margin-bottom:9px;margin-top:16px}#rail .sect{margin-top:18px}}
@media(max-width:800px){.searchbox kbd{display:none}.searchbox .ic{height:34px}.tr .name .ell{white-space:normal;overflow-wrap:anywhere}.item .ic{height:40px}.heading .go{font-size:13px;height:40px}.docmeta .tag{font-size:12px}.previewbar .ic{height:40px;width:40px}.drawer{min-height:46px}}
@container (max-width:660px){
 .shelf .tr.item{grid-template-columns:minmax(0,1fr) auto;position:relative;min-height:100px;padding:12px 2px 12px 57px;column-gap:8px;row-gap:1px}
 .shelf .item .name{font-weight:570;font-size:14px}
 .shelf .cover,.shelf .fileicon{position:absolute;top:50%;transform:translateY(-50%);left:0;width:45px}
 .shelf .cover{height:63px}
 .shelf .item .ops{flex-wrap:nowrap;gap:0;max-width:115px}
 .shelf .item .type{font-size:11px;padding:1px 6px}
 .shelf .item .attr{color:#686b74}
 .shelf .item .ops .ic{width:31px}
 .wide .item .name{font-size:14px}.bin .item .addr:before{content:"原位置  "}
 .tile .dir b{font-size:14px}.tile .dir small{font-size:12px}
}
@container (max-width:340px){.shelf .item .ops{flex-direction:column}.toolbar .switch button{width:23px}.section{gap:3px}.textbtn{font-size:12px}.tile .dir .grow{flex-wrap:wrap}.heading .go{font-size:12px;padding:0 9px}}


a{color:inherit;text-decoration:none}
a.act,.back{color:var(--accent)}.back{display:inline-flex;align-items:center;gap:4px}
a:is(.go,.ic,.profile,.drawer,.act,.danger),#menu a{display:inline-flex;align-items:center;gap:8px;border-radius:8px;overflow-wrap:anywhere}
a:is(.go,.ic,.act,.danger),button.act{justify-content:center}
a.drawer,a.profile{gap:12px}
a:hover{color:var(--accent)}
a.drawer:hover,a.profile:hover,#menu a:hover,a.ic:hover{background:var(--tint)}
a.danger:hover{color:var(--danger)}
#menu a{display:flex;justify-content:flex-start;width:100%;min-height:38px;padding:0 10px;gap:10px;font-size:13.5px}
.crumbs{overflow-x:auto;scrollbar-width:thin;overscroll-behavior:contain}
.crumbs>*{flex:none}
.crumbs strong,.crumbs a{max-width:min(250px,35vw);white-space:normal;overflow-wrap:anywhere;line-height:1.35}
.crumbs{max-height:58px;overflow:auto}
.dir,.name,.tr,.wide .ops,.heading,.top,.note,.ask,.queue,.field{overflow-wrap:anywhere}
.dir b{padding-right:2px}
.crumbs .ell{overflow:visible}
.textbtn select,#bin{border:none;max-width:min(200px,45vw);background:white;color:var(--muted);font:inherit;padding:4px;cursor:pointer}
#bin{border:1px solid var(--edge);border-radius:8px;padding:0 8px}
.tiles .th{display:none}
.tiles .name .ell,.tr .name .ell{white-space:normal;max-width:100%;overflow-wrap:anywhere}
.tr .name>span{min-width:0}
.tiles .name{padding-top:4px}
.tiles .meta{display:block;margin-left:0}
.tiles .size{display:block}
.tiles .item.pickable{cursor:pointer}
.tiles .item>.name{display:flex;flex:none}
.tiles .item:hover{border-color:#babcc3}
.tr .name>a{min-width:0}
.tr .name{overflow-wrap:anywhere}
.tr a.name{align-self:stretch}
.tr.item .name{padding-block:8px}
.foldertiles .dir{min-width:0}
.toolbar button{color:var(--muted)}
.toolbar button.current{color:var(--accent)}
#list:has(>.reader){display:flex;flex-direction:column;padding:0;max-width:820px;margin-inline:auto}
#list>.reader .prose{font-size:16px}
.reader img{max-width:100%;max-height:78dvh;object-fit:contain;display:block;border-radius:10px;margin:12px 0}
.reader .prose p+p{margin-top:9px}
.prose code{font-family:Consolas,monospace;background:var(--side);border-radius:5px;padding:2px 5px}
.prose pre{padding:14px;background:var(--side);border-radius:8px}
.prose pre code{padding:0}
.prose h3,.prose h4,.prose h5,.prose h6{margin:14px 0 6px}
#list>.previewfooter{max-width:720px;width:100%;align-self:center}
#detail:has(>a),#detail[aria-busy]{padding:32px;gap:16px;color:var(--muted)}
#detail>a{color:var(--accent)}
.entry .lake{background:linear-gradient(145deg,#dfedff,#a1d2ff 55%,#83b3f3)}
.entry .sky{position:absolute;inset:0;display:block;height:100%;overflow:clip}
.entry .sky svg{height:120%;width:100%;position:absolute;left:0;bottom:-10%}
.entry .sky path:nth-of-type(4){fill:#a8d6ff}
.entry .sky path:nth-of-type(3){fill:#74a6e3}
.entry .sky path:nth-of-type(1){fill:#87b9ef}
.entry .sky path:nth-of-type(2){fill:#78afe9}
.entry .sky path:nth-of-type(7){fill:#e7f4ff}
.entry .sky path:nth-of-type(8){fill:#3972c2}
.entry .sky path:last-child{stroke:white}.entry .sky circle{fill:#f4faff}
.entry .branding{align-self:flex-start}
.entry .branding div{gap:28px}
.field input,form label input{font:inherit;color:var(--ink);background:white;border:1px solid var(--edge);border-radius:9px;padding:11px 13px;width:100%;line-height:1.55}
.field input:focus,form label input:focus{border-color:var(--accent);box-shadow:0 0 0 3px #24252816}
.err,.gate-err,.queue .bad{color:var(--danger)}
.note,.actions,.ask,.top{margin:16px 0;line-height:1.7}
.note,.top small,.gate-hint{font-size:14px;color:var(--muted)}
.top small{font-weight:450;display:block;margin-top:5px}
.top,.actions,.acts{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px}
.actions,.acts{justify-content:flex-start}
form.actions,.ask{font-size:15px}
#list>form label{display:block;margin:14px 0;max-width:460px}
#list>form label input{display:block;margin-top:6px}
button.solid,.actions .go,.acts button,#help button{border-radius:8px;background:var(--action);color:white;font-size:14px;padding:9px 17px;min-height:40px;height:auto}
form:has([name=action]:is([value=empty],[value=purge],[value=loose],[value=account-drop],[value=shelf-purge])) button.solid{background:var(--danger)}
.actions .danger{border:1px solid var(--danger);padding:8px 15px}
.wide .ops a{min-height:38px;padding:0 7px;--z:17px;font-size:13.5px}
.cover{color:var(--ink);background:linear-gradient(150deg,#ebf6ff,#92b8ec);overflow-wrap:anywhere;text-align:center;padding:11px 6px;letter-spacing:.4px}
.cover.c1{background:linear-gradient(150deg,#fff8e1,#e99f81)}
.cover.c2{background:linear-gradient(150deg,#e8f6ed,#9acac1)}
.cover.c3{background:linear-gradient(150deg,#ebf6ff,#8999d9)}
.cover.c4{background:linear-gradient(150deg,#faeef7,#e5a9b7)}
.cover.c5{background:linear-gradient(150deg,#fffbe4,#efc689)}
.cover:after{content:"";position:absolute;inset:54% 0 0;background:linear-gradient(145deg,#fff6,#19406920);clip-path:polygon(0 44%,28% 0,65% 58%,83% 35%,100% 49%,100% 100%,0 100%)}
.flag{flex:none}
.queue{padding:12px 16px;list-style:none;border:1px solid var(--edge);border-radius:10px;margin-bottom:16px}
.queue li{display:grid;gap:12px;grid-template-columns:minmax(0,1fr) minmax(60px,25%) minmax(70px,22%);padding:9px 0;align-items:center}
.queue .bar{height:6px;background:var(--line);border-radius:9px}
.bar i{display:block;height:100%;width:0;background:var(--accent);border-radius:inherit}
.queue .sum{display:block;color:var(--muted)}
.modal{position:fixed;inset:0;background:#17181e66;display:grid;place-items:center;z-index:40}
.modal .box,#help{width:min(92vw,460px);border:none;max-height:90dvh;border-radius:16px;padding:24px;overflow:auto;background:#fff;color:var(--ink);overflow-wrap:anywhere;box-shadow:var(--shadow)}
#help::backdrop{background:#17181e66}
.modal p,#help p{padding:12px 0;line-height:1.8}
.acts button:not(.primary){border:1px solid var(--edge);background:white;color:var(--text)}
.acts button[data-mode=overwrite]{color:var(--danger)}
@media(max-width:800px){.wide .ops a{padding:0 3px}.entry .sky svg{bottom:-5%;height:112%;left:0;width:100%}.entry .lake .branding{height:54px;align-self:start;position:absolute;top:0;left:0;right:0;background:linear-gradient(#f2f3f5ff,#f2f3f500)}.crumbs{max-height:44px}.entry .branding span{font-size:15px}}
@container(max-width:450px){.table:not(.wide) .tr .name{padding:0}.table:not(.wide) .tr.item{grid-template-columns:minmax(0,1fr) 39px}.table:not(.wide) .item .size{display:inline}.table:not(.wide) .item .ic{grid-row:1/4}.wide .tr .name{flex-wrap:wrap;gap:5px}.wide .tr .ops{flex-direction:column;align-items:end}.bin .item .attr:nth-last-child(2):before{content:""}.shelf .tr.item{padding-left:57px}}

.tile .stamp{width:36px;height:36px;border-radius:9px;display:grid;place-items:center;--z:21px;flex:none}
.stamp.c0{color:#516c86;background:#e3ebf2}.stamp.c1{color:#aa572d;background:#f9e8d9}
.stamp.c2{color:#3d7457;background:#e0eee3}.stamp.c3{color:#725e8f;background:#ede7f4}
.stamp.c4{color:#a6721f;background:#f9efcf}.stamp.c5{color:#26746b;background:#dcf0ec}
.tile .dir b{min-width:0;overflow-wrap:anywhere;font-weight:510}
.tile .dir small{flex:none}.tile .ic{top:14px;right:12px}
.previewbar .tab{padding-inline:16px;font-size:14px}
#detail .docmeta{margin:13px 0 21px}
#detail .docmeta .tag{padding:3px 9px;font-size:12.5px}
#detail .reader .prose img:first-child:not(:only-child){margin-bottom:17px}
#detail{background:#ffffff}.section h1,.section h2{font-size:18px}
#rail .sect{margin:18px 0 0}#rail .sect+h2{margin-top:38px}
.drawer{padding-inline:11px;--z:18px;min-height:47px}
#rail{padding-inline:17px}
.searchbox kbd{background:transparent;border:0}
.tr .name{gap:9px;font-size:14px}
.tr.item.selected{border-radius:0;border-color:var(--line)}
@container(min-width:680px){.table:not(.wide,.shelf,.tiles) .tr{grid-template-columns:minmax(0,1fr) 198px 135px 36px}}
@media(min-width:1151px){.previewbar{gap:12px;margin-inline:25px}.reader h1{font-size:24px}}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}

"""
SPRITE = """<svg width="0" height="0" style="position:absolute" aria-hidden="true">
<symbol id="ic-notebook" viewBox="0 0 24 24"><path d="M6.5 3.2h11.6a1.7 1.7 0 0 1 1.7 1.7v15a1 1 0 0 1-1 1H6.6a2.6 2.6 0 0 1-2.6-2.6V5.9a2.6 2.6 0 0 1 2.5-2.7ZM4 18.7a2.6 2.6 0 0 1 2.6-2.6h13.2M8.5 3.5v12.3"/></symbol>
<symbol id="ic-open" viewBox="0 0 24 24"><path d="M2.4 5.2Q7 3.6 12 6.6q5-3 9.6-1.4v14.1Q16.8 17.6 12 20q-5-2.4-9.6-.7ZM12 6.6V20"/></symbol>
<symbol id="ic-inbox" viewBox="0 0 24 24"><path d="M2.5 13.1 6.3 5a1.3 1.3 0 0 1 1.2-.8h9c.7 0 1 .3 1.2.8l3.8 8.1v4.8a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2ZM3 13h5.4l1.7 3h3.8l1.6-3H21"/></symbol>
<symbol id="ic-people" viewBox="0 0 24 24"><circle cx="9.2" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.8-5.9 6.7-5.9s6.8 2.3 6.8 5.9M15.6 4.7a3.5 3.5 0 0 1 0 6.7m2 3.2c2.7.8 3.9 2.9 3.9 5.4"/></symbol>
<symbol id="ic-md" viewBox="0 0 24 24"><path fill="currentColor" fill-opacity=".09" d="M6 2.5h8l5.5 5.6v11.7a1.7 1.7 0 0 1-1.7 1.7H6.2a1.7 1.7 0 0 1-1.7-1.7V4.2A1.7 1.7 0 0 1 6 2.5Z"/><path d="M13.6 3v4.2c0 .6.5 1 1.1 1h4.2m-10.6 4h7.3m-7.3 4h5.2"/></symbol>
<symbol id="ic-style-folder" viewBox="0 0 24 24"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"/></symbol>
<symbol id="ic-style-brief" viewBox="0 0 24 24"><rect x="2" y="6.5" width="20" height="14.5" rx="3"/><path d="M8 6V4q0-1 1-1h6q1 0 1 1v2M2.5 12h19M12 11v3"/></symbol>
<symbol id="ic-style-peak" viewBox="0 0 24 24"><circle cx="17.5" cy="5" r="2.3"/><path d="M1.3 20 9 6l8 14H1.3ZM13 13l3-4 7 11h-5"/></symbol>
<symbol id="ic-style-open" viewBox="0 0 24 24"><path d="M2.4 5.2Q7 3.6 12 6.6q5-3 9.6-1.4v14.1Q16.8 17.6 12 20q-5-2.4-9.6-.7ZM12 6.6V20"/></symbol>
<symbol id="ic-style-nib" viewBox="0 0 24 24"><path d="m3 21 3-13 8-5 7 7-5 8-13 3zm0 0 7-7M12 5l7 7"/><circle cx="11" cy="13" r="1.6"/></symbol>
<symbol id="ic-style-lamp" viewBox="0 0 24 24"><path d="M9 18c0-4-4-4-4-9a7 7 0 1 1 14 0c0 5-4 5-4 9ZM10 21.4h4"/></symbol>
<symbol id="ic-style-star" viewBox="0 0 24 24"><path d="M12 3.5l2.6 5.5 6 .7-4.4 4.1 1.2 6-5.4-3-5.4 3 1.2-6-4.4-4.1 6-.7z"/></symbol>
<symbol id="ic-style-sparkle" viewBox="0 0 24 24"><path d="M11 3.5l1.9 5.1 5.1 1.9-5.1 1.9-1.9 5.1-1.9-5.1-5.1-1.9 5.1-1.9z"/><path d="M18.5 15l.8 1.7 1.7.8-1.7.8-.8 1.7-.8-1.7-1.7-.8 1.7-.8z"/></symbol>
<symbol id="ic-style-target" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="12" r="5.2"/><path d="M12 12h.1" stroke-width="3"/></symbol>
<symbol id="ic-style-cal" viewBox="0 0 24 24"><rect x="3.4" y="5.1" width="17.2" height="15.5" rx="2.6"/><path d="M7.6 3v4m8.8-4v4m-12.6 3h16.4"/></symbol>
<symbol id="ic-style-gear" viewBox="0 0 24 24"><path d="m9.4 4 .6-2h4l.6 2 1.9.9 2-.8 2.8 3-1 1.9.7 2 1.6.8-.5 3.9-2 .4-1.3 1.7.3 2.2-3.6 1.8-1.5-1.5h-3.7l-1.5 1.5L5.2 20l.3-2.2-1.3-1.7-2-.4-.5-3.9L3.3 11l.7-2-1-1.9 2.8-3 2 .8Z" transform="translate(.3 .4) scale(.95)"/><circle cx="12" cy="12" r="3.3"/></symbol>
<symbol id="ic-style-chat" viewBox="0 0 24 24"><path d="M4.5 5.5h15a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H10l-4.5 3.5v-3.5h-1a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z"/></symbol>
<symbol id="ic-style-image" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="M21 16l-5-5-9.5 9"/></symbol>
<symbol id="ic-style-notebook" viewBox="0 0 24 24"><path d="M6.5 3.2h11.6a1.7 1.7 0 0 1 1.7 1.7v15a1 1 0 0 1-1 1H6.6a2.6 2.6 0 0 1-2.6-2.6V5.9a2.6 2.6 0 0 1 2.5-2.7ZM4 18.7a2.6 2.6 0 0 1 2.6-2.6h13.2M8.5 3.5v12.3"/></symbol>
<symbol id="ic-style-mind" viewBox="0 0 24 24"><circle cx="6" cy="12" r="2.5"/><path d="M8.5 12h3M11.5 6.5v11M11.5 6.5h8M11.5 12h8M11.5 17.5h8"/></symbol>
<symbol id="ic-style-tag" viewBox="0 0 24 24"><path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3a1.5 1.5 0 0 1 0 2.1l-6.2 6.2a1.5 1.5 0 0 1-2.1 0z"/><circle cx="8" cy="8" r="1.4"/></symbol>
<symbol id="ic-folder3" viewBox="0 0 40 40">
<defs><linearGradient id="ff" x2="0" y2="1"><stop stop-color="#a7aab3"/><stop offset="1" stop-color="#242528"/></linearGradient></defs>
<g stroke="none"><path fill="#242528" d="M2.4 10a4 4 0 0 1 4-4h9.4c2.6 0 3.8 4.2 6.1 4.2h11.3a4.1 4.1 0 0 1 4.1 4.1v15.1H2.4Z"/><rect x="5.7" y="12.2" width="28.4" height="10" rx="2" fill="#e8e9ec"/><path d="M1.5 17.6c-.2-2 1-3.6 3.4-3.6h30.2c2.2 0 3.5 1.7 3.3 3.8l-1.6 13a4 4 0 0 1-4.1 3.3H7.1a4 4 0 0 1-4-3.4Z" fill="url(#ff)"/></g>
</symbol>
<symbol id="ic-image" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="M21 16l-5-5-9.5 9"/></symbol>
<symbol id="ic-doc" viewBox="0 0 24 24"><path d="M6 2.8h8.1l5.2 5.3v11.2c0 1-.8 1.9-1.9 1.9H6.5a1.8 1.8 0 0 1-1.8-1.9V4.7A1.9 1.9 0 0 1 6 2.8Z"/><path d="M13.8 3.2v4.2c0 .6.4 1 1 1H19M8.5 12.2h7M8.5 16H14"/></symbol>
<symbol id="ic-table" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M3 9.5h18M3 15h18M9 4v16M15 4v16"/></symbol>
<symbol id="ic-code" viewBox="0 0 24 24"><path d="M8.5 7L3.5 12l5 5M15.5 7l5 5-5 5"/></symbol>
<symbol id="ic-file" viewBox="0 0 24 24"><path d="M6.5 3h7l4 4v13a1 1 0 0 1-1 1h-10a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M13.5 3v4h4"/></symbol>
<symbol id="ic-cal" viewBox="0 0 24 24"><rect x="3.4" y="5.1" width="17.2" height="15.5" rx="2.6"/><path d="M7.6 3v4m8.8-4v4m-12.6 3h16.4"/></symbol>
<symbol id="ic-chev" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></symbol>
<symbol id="ic-check" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></symbol>
<symbol id="ic-trash" viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></symbol>
<symbol id="ic-help" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.3 9a2.8 2.8 0 1 1 4.8 2.1C13 12 12 12.2 12 13.5M12 16.8v.2" stroke-width="1.95"/></symbol>
<symbol id="ic-grid" viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="6.3" height="6.3" rx="1.3"/><rect x="14.2" y="3.5" width="6.3" height="6.3" rx="1.3"/><rect x="3.5" y="14.2" width="6.3" height="6.3" rx="1.3"/><rect x="14.2" y="14.2" width="6.3" height="6.3" rx="1.3"/></symbol>
<symbol id="ic-split" viewBox="0 0 24 24"><rect x="2.7" y="4.1" width="18.6" height="15.8" rx="2"/><path d="M14.2 4.3v15.5"/><path d="M14.2 4.4h5.9v15h-5.9z" fill="currentColor" stroke="none" opacity=".22"/></symbol>
<symbol id="ic-expand" viewBox="0 0 24 24"><path d="M9 4H4v5M15 4h5v5M4 15v5h5m11-5v5h-5"/></symbol>
<symbol id="ic-upload" viewBox="0 0 24 24"><path d="M12 15V3.5M7 8.5l5-5 5 5M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></symbol>
<symbol id="ic-download" viewBox="0 0 24 24"><path d="M12 3v12M7 10l5 5 5-5M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></symbol>
<symbol id="ic-restore" viewBox="0 0 24 24"><path d="M3.5 10a8.5 8.5 0 1 1 2.3 8.2M3.3 4.3V10H9M12 7.7V13l3.2 1.8"/></symbol>
<symbol id="ic-swap" viewBox="0 0 24 24"><path d="M7 4v16m-3-13 3-3 3 3M17 20V4m3 13-3 3-3-3"/></symbol>
<symbol id="ic-search" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></symbol>
<symbol id="ic-sidebar" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></symbol>
<symbol id="ic-folder" viewBox="0 0 24 24"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"/></symbol>
<symbol id="ic-sync" viewBox="0 0 24 24"><path d="M20 12a8 8 0 0 1-14.3 4.9M4 12a8 8 0 0 1 14.3-4.9"/><path d="M19 3v4.5h-4.5M5 21v-4.5h4.5"/></symbol>
<symbol id="ic-down" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></symbol>
<symbol id="ic-dotmenu" viewBox="0 0 24 24"><path stroke-width="3.5" d="M4.5 12h0m7.5 0h0m7.5 0h0"/></symbol>
<symbol id="ic-list" viewBox="0 0 24 24"><path d="M9 5.5h12M9 12h12M9 18.5h12"/><path d="M3.6 5.5h0m0 6.5h0m0 6.5h0" stroke-width="3"/></symbol>
<symbol id="ic-left" viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></symbol>
<symbol id="ic-close" viewBox="0 0 24 24"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></symbol>
</svg>"""
BRAND = """<div class="branding"><svg class="mark" xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36" role="img" aria-label="Spark">
  <defs><linearGradient id="graphite" x2=".8" y2="1"><stop stop-color="#44454b"/><stop offset="1" stop-color="#191a1e"/></linearGradient></defs>
  <rect width="36" height="36" rx="10" fill="url(#graphite)"/>
  <path fill="white" d="M5.6 22.1C9.1 16.5 13.1 10 15.9 10c3.6 0 2.3 4.2 1.1 7.6 2.8-3.2 6.3-7.2 8.3-5.3 2.4 2.2-2.7 7.9-.6 7.8 1.7-.1 4.2-3.2 6-4.4.8-.5 1.4.1 1 .9-2.1 3.1-5.5 6.6-8.4 6.6-3.4 0-3.1-3.3-1.9-6.2-2.3 1.8-4.6 6.1-7.2 6.1-3 0-1.8-3.2-.2-7.8-2.4 2.2-4.2 6.7-6.1 8.9-1.6 1.9-3.6.1-2.3-2.1Z"/>
  <path fill="#ffffff" d="M28 21.3q.7 3.3 3.9 4.1-3.2.8-3.9 4.1-.8-3.3-4-4.1 3.2-.8 4-4.1Z"/>
</svg><div><b>Spark</b><span>笔记柜</span></div></div>"""
if PINE_ART.is_file():
    STYLE += """
    .sky svg{display:none}
    #side .sky{width:calc(100% - 34px);margin-inline:17px;height:min(19vh,168px);background:url('/files/pine-lake.png') 0 30%/305% auto;mask-image:linear-gradient(transparent,#000 65%,transparent);opacity:.32;filter:grayscale(1)}
    .entry .sky{background:linear-gradient(#ffffffda,transparent 50%),url('/files/pine-lake.png') .4% 21%/305% auto no-repeat}
    .entry .lake{background:#f0f0f3}
    @media(max-width:800px){.entry .sky{background-position:0 31%}}
    """

LANDSCAPE = """<div class="sky" aria-hidden="true">
 <svg viewBox="0 0 260 200" preserveAspectRatio="xMidYMid slice">
 <defs><linearGradient id="mist" x1="0" y1="0" x2=".3" y2="1"><stop stop-color="#bcd9ff" stop-opacity=".55"/><stop offset="1" stop-color="#edf5ff" stop-opacity=".18"/></linearGradient></defs>
 <circle cx="185" cy="70" r="24" fill="#e2efff"/>
 <path d="M0 100l55-20 18 5 40-16 29 16 25-8 33 10 40-26 20 8v83H0Z" fill="#e9eaef"/>
 <path d="M0 66q33 10 57 27l30-6 34 6 39 22 58-18 42-4v75H0Z" fill="#d8e9ff"/>
 <path d="M0 84q42 15 65 23l35 11 27 4h21l60-14 30-14 22-9v98H0Z" fill="url(#mist)"/>
 <path d="M0 111q71 5 99 13l49-1 108-10h4v70H0Z" fill="#ebf5ff"/>
 <path d="M0 146h68m-30-5h66m45-11h94m-78 12h71M7 161h104m15 9h44m-28-12h125M27 133h28m9 0h14m35-4h21" stroke="white" stroke-width="1.7" opacity=".85" stroke-linecap="round"/>
 <path d="M157 105l-1 32h-15Z" fill="#fff"/><path d="M158 114l1 23h12Z" fill="#c4dbfa"/><path d="M138 139h35l-6 4h-23Z" fill="#a9cafd"/>
 <path d="M72 46q6 0 9 4 3-6 10-7m8 17q4-1 7 2 2-4 6-5m-58 1q5 0 7 3 3-5 8-6" fill="none" stroke="#a7c8f6" stroke-width="1.6" stroke-linecap="round"/>
 </svg></div>"""
CABINET_JS = r"""
(() => {
  "use strict";
  const $ = selector => document.querySelector(selector);
  const frame = $("#frame"), panel = $("#detail"), files = $("#files");
  const menu = $("#menu"), search = $("#search"), narrow = matchMedia("(max-width:1150px)");
  const mobile = matchMedia("(max-width:800px)");
  let selected, pending, trigger;
  const storage = {
    get(key) { try { return sessionStorage.getItem("spark." + key); } catch { return null; } },
    set(key, value) { try { sessionStorage.setItem("spark." + key, value); } catch {} }
  };

  function closeMenu() {
    menu.hidden = true;
    if (trigger) trigger.setAttribute("aria-expanded", "false");
    trigger = null;
  }
  function showMenu(button) {
    if (button === trigger) return closeMenu();
    closeMenu();
    trigger = button;
    trigger.setAttribute("aria-expanded", "true");
    const item = button.closest("[data-trash]");
    const target = item.querySelector("a");
    menu.replaceChildren();
    function add(name, href, cls) {
      const a = document.createElement("a");
      a.href = href;
      a.className = cls;
      a.textContent = name;
      menu.append(a);
    }
    if (item.classList.contains("tile")) add("打开文件夹", target.href, "");
    else {
      add("单独打开", target.href, "");
      const url = new URL(target.href);
      url.pathname = url.pathname.replace(/\/open$/, "/file");
      add("下载文件", url, "");
    }
    add("移入回收站", item.dataset.trash, "danger");
    menu.hidden = false;
    const r = button.getBoundingClientRect();
    menu.style.left = Math.max(10, r.right - menu.offsetWidth) + "px";
    menu.style.top = Math.max(10, r.bottom + menu.offsetHeight > innerHeight - 12 ?
      r.top - menu.offsetHeight - 4 : r.bottom + 4) + "px";
    menu.firstElementChild.focus();
  }
  function switchPanel(open) {
    panel.hidden = !open;
    document.querySelector('[data-action="panel"]')?.classList.toggle("current", open);
    if (!open) {
      pending?.abort();
      frame.classList.remove("expanded");
      selected?.classList.remove("selected");
    }
    $("#list").inert = open && narrow.matches;
  }
  function closePreview() {
    switchPanel(false);
    storage.set("preview", "off");
    selected?.querySelector("a").focus({preventScroll:true});
  }
  async function preview(row) {
    if (!row) return;
    pending?.abort();
    const controller = pending = new AbortController();
    selected?.classList.remove("selected");
    selected = row;
    row.classList.add("selected");
    const link = row.querySelector(".name");
    const url = new URL(link.href);
    url.searchParams.set("panel", "1");
    switchPanel(true);
    panel.textContent = "正在读取…";
    panel.setAttribute("aria-busy", "true");
    try {
      const response = await fetch(url, {signal:controller.signal, headers:{Accept:"application/json"}});
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (controller.signal.aborted) return;
      // 仅使用 open_main 已转义的本地模板，不插入原始笔记或错误响应。
      panel.innerHTML = data.preview;
    } catch {
      if (controller.signal.aborted) return;
      const retry = document.createElement("a");
      retry.href = link.href;
      retry.textContent = "预览失败，单独打开";
      const close = document.createElement("button");
      close.textContent = "关闭预览";
      close.dataset.action = "close";
      panel.replaceChildren(retry, close);
    } finally {
      if (!controller.signal.aborted) {
        panel.removeAttribute("aria-busy");
        if (narrow.matches) panel.querySelector('[data-action="close"]').focus();
      }
    }
  }
  function layout(view) {
    if (!files) return;
    files.className = view === "grid" ? "tiles" : "table";
    document.querySelectorAll(".switch button").forEach(b => {
      const active = b.dataset.action === view;
      b.classList.toggle("current", active);
      b.setAttribute("aria-pressed", String(active));
    });
  }
  if (files) {
    const rows = Array.from(files.querySelectorAll(".pickable"));
    $("#sort").addEventListener("change", e => {
      const key = e.target.value;
      const ordered = rows.slice();
      if (key === "name") {
        const collator = new Intl.Collator("zh-CN", {numeric:true});
        ordered.sort((a,b) => collator.compare(a.querySelector("a").title, b.querySelector("a").title));
      } else if (key === "modified") {
        ordered.sort((a,b) => b.querySelector(".meta").textContent.localeCompare(a.querySelector(".meta").textContent));
      }
      const fragment = document.createDocumentFragment();
      for (const row of ordered) fragment.append(row);
      files.append(fragment);
    });
    layout(storage.get("layout") || "list");
    if (!narrow.matches && storage.get("preview") !== "off") preview(rows[0]);
    narrow.addEventListener("change", () => switchPanel(false));
  }
  function navigation(open) {
    frame.classList.toggle("showNav", open);
    $("#main").inert = open;
    (open ? $("#side a") : $("#top button"))?.focus();
  }
  mobile.addEventListener("change", () => navigation(false));
  document.addEventListener("click", e => {
    const button = e.target.closest("[data-action]");
    const action = button?.dataset.action;
    if (action !== "more") closeMenu();
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const row = e.target.closest(".pickable");
    if (row && !button) {
      e.preventDefault();
      storage.set("preview", "on");
      preview(row);
      return;
    }
    switch (action) {
      case "nav":
        if (mobile.matches) navigation(!frame.classList.contains("showNav"));
        else frame.classList.toggle("compact");
        break;
      case "help": $("#help").showModal(); break;
      case "refresh": location.reload(); break;
      case "clear": search.value = ""; search.form.requestSubmit(); break;
      case "grid": case "list":
        layout(action);
        storage.set("layout", action);
        break;
      case "more": showMenu(button); break;
      case "panel":
        if (!panel.hidden) closePreview();
        else { storage.set("preview", "on"); preview(selected || $(".pickable")); }
        break;
      case "close": closePreview(); break;
      case "expand": frame.classList.toggle("expanded"); break;
      case "raw": case "formatted": {
        const host = button.closest("#detail, #list");
        const raw = host.querySelector(".raw");
        if (!raw) break;
        raw.hidden = action !== "raw";
        host.querySelector(".prose").hidden = !raw.hidden;
        host.querySelectorAll(".tab").forEach(tab => tab.classList.toggle("current", tab === button));
        host.querySelector(".reader").scrollTop = 0;
        break;
      }
    }
  });
  $("#bin")?.addEventListener("change", e => {
    const url = new URL(location.href);
    url.searchParams.set("lib", e.target.value);
    location.assign(url);
  });
  document.addEventListener("keydown", e => {
    if (e.isComposing || $("dialog[open]") || $("#clash:not([hidden])")) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && search) {
      e.preventDefault();
      search.focus();
      search.select();
    }
    if (e.key === "Escape") {
      if (trigger) { trigger.focus(); closeMenu(); }
      else if (frame.classList.contains("showNav")) navigation(false);
      else if (frame.classList.contains("expanded")) frame.classList.remove("expanded");
      else if (!panel.hidden) closePreview();
    }
  });
  document.addEventListener("focusin", e => {
    if (trigger && !menu.contains(e.target) && e.target !== trigger) closeMenu();
  });
  $("#list").addEventListener("scroll", closeMenu);
  window.addEventListener("resize", closeMenu);
})();
"""


def e(text: object) -> str:
    return html.escape(str(text), quote=True)


def inside(root: Path, path: Path) -> bool:
    path = path.resolve()
    root = root.resolve()
    return path == root or root in path.parents


def libraries(root: Path) -> list[str]:
    spark = root / SPARK
    if not spark.is_dir():
        return []
    names = []
    for child in spark.iterdir():
        try:
            resolved = child.resolve()
        except OSError:
            continue
        if not inside(root, resolved) or child.name.startswith(".") or not child.is_dir():
            continue
        names.append(child.name)
    names.sort()
    return names


def shown_libraries(root: Path) -> list[str]:
    found = libraries(root)
    if found:
        return found
    return [ROOT_LIB]


def library_dir(root: Path, name: str) -> Path:
    if name == ROOT_LIB:
        if libraries(root):
            raise FileNotFoundError("没有这个笔记库")
        return root.resolve()
    if name not in libraries(root):
        raise FileNotFoundError("没有这个笔记库")
    path = (root / SPARK / name).resolve()
    if path.parent != (root / SPARK).resolve():
        raise PermissionError("路径不对")
    return path


def assert_note_rel(lib: str, rel: str) -> None:
    rel = rel.replace("\\", "/").strip("/")
    if lib == ROOT_LIB and (rel == SPARK or rel.startswith(SPARK + "/")):
        raise PermissionError("路径不对")


def lib_label(name: str) -> tuple[str, str]:
    if name == ROOT_LIB:
        return "笔记库", "/"
    return name, f"spark/{name}"


def loose_entries(root: Path) -> list[Path]:
    if not libraries(root):
        return []
    found = []
    for child in root.iterdir():
        try:
            resolved = child.resolve()
        except OSError:
            continue
        if not inside(root, resolved) or child.name.startswith(".") or child.name in (SPARK, BOOKS):
            continue
        found.append(child)
    return sort_children(found, "", load_order(root))


BOOK_SUFFIXES = {".epub", ".txt", ".mobi", ".azw3", ".pdf"}


def shelf_books(root: Path) -> list[Path]:
    base = root / BOOKS
    if not base.is_dir():
        return []
    found = []
    for path in base.rglob("*"):
        if not path.is_file() or path.suffix.lower() not in BOOK_SUFFIXES:
            continue
        rel = path.relative_to(base).as_posix()
        if any(part.startswith(".") for part in rel.split("/")):
            continue
        found.append(path)
    return sorted(found, key=lambda p: p.name.lower())


BOOK_LIMIT = 300 * 1024 * 1024


def shelf_root(root: Path) -> Path:
    path = (root / BOOKS).resolve()
    if not inside(root, path):
        raise PermissionError("路径不对")
    path.mkdir(parents=True, exist_ok=True)
    return path


def shelf_file(root: Path, rel: str) -> Path:
    path = child_in(shelf_root(root), rel)
    if not path.is_file():
        raise FileNotFoundError("找不到")
    if path.suffix.lower() not in BOOK_SUFFIXES:
        raise PermissionError("不支持的格式")
    if any(part.startswith(".") for part in path.relative_to(shelf_root(root)).parts):
        raise PermissionError("路径不对")
    return path


def _alt_book_name(name: str, n: int) -> str:
    path = Path(name)
    return f"{path.stem} ({n}){path.suffix}"


def book_filename(name: str) -> str:
    filename = Path(name.replace("\\", "/")).name
    if not filename or filename.startswith(".") or filename in {".", ".."}:
        raise PermissionError("路径不对")
    if Path(filename).suffix.lower() not in BOOK_SUFFIXES:
        raise PermissionError("不支持的格式")
    return filename


def free_book_path(folder: Path, filename: str) -> Path:
    """同名文件已存在时，找一个“名字 (2).epub”这样没被占用的路径。"""
    dest = folder / filename
    n = 2
    while dest.exists():
        dest = folder / _alt_book_name(filename, n)
        n += 1
    return dest


def check_shelf_name(root: Path, name: str) -> dict[str, object]:
    """上传前问一下：书架里有没有同名文件，另存的话会叫什么。"""
    filename = book_filename(name)
    folder = shelf_root(root)
    exists = (folder / filename).exists()
    return {"name": filename, "exists": exists, "alt": free_book_path(folder, filename).name if exists else filename}


def store_shelf_book(root: Path, name: str, data: bytes, mode: str = "rename") -> Path:
    filename = book_filename(name)
    if len(data) > BOOK_LIMIT:
        raise PermissionError("单个文件不超过 300MB")
    folder = shelf_root(root)
    dest = folder / filename
    if dest.exists() and mode == "overwrite":
        move_to_trash(folder, dest)
    elif dest.exists():
        dest = free_book_path(folder, filename)
    dest.write_bytes(data)
    return dest


def shelf_trash_book(root: Path, rel: str) -> None:
    move_to_trash(shelf_root(root), shelf_file(root, rel))


def split_upload(content_type: str, body: bytes) -> tuple[dict[str, str], str, bytes]:
    marker = ""
    for part in content_type.split(";"):
        item = part.strip()
        if item.startswith("boundary="):
            marker = item.split("=", 1)[1].strip().strip('"')
    if not marker:
        raise ValueError("不是文件上传")
    fields: dict[str, str] = {}
    filename = ""
    data = b""
    for chunk in body.split(("--" + marker).encode()):
        chunk = chunk.strip(b"\r\n")
        if not chunk or chunk == b"--":
            continue
        header, sep, payload = chunk.partition(b"\r\n\r\n")
        if not sep:
            continue
        if payload.endswith(b"\r\n"):
            payload = payload[:-2]
        text = header.decode("utf-8", "replace")
        name = text.split('name="', 1)[1].split('"', 1)[0] if 'name="' in text else ""
        if 'filename="' in text:
            filename = text.split('filename="', 1)[1].split('"', 1)[0]
            data = payload
        elif name:
            fields[name] = payload.decode("utf-8", "replace").strip()
    if not filename:
        raise ValueError("没有选择文件")
    return fields, filename, data


def loose_target(root: Path, name: str) -> Path:
    if not name or "/" in name or "\\" in name or name.startswith(".") or name == SPARK:
        raise PermissionError("路径不对")
    matches = [p for p in loose_entries(root) if p.name == name]
    if not matches:
        raise FileNotFoundError("找不到")
    return matches[0]


def child_in(base: Path, rel: str) -> Path:
    rel = rel.replace("\\", "/").strip()
    parts = [p for p in rel.split("/") if p not in ("", ".")]
    if any(p == ".." or p.startswith(".") for p in parts):
        raise PermissionError("路径不对")
    path = base.joinpath(*parts).resolve() if parts else base.resolve()
    base_r = base.resolve()
    if path != base_r and base_r not in path.parents:
        raise PermissionError("路径不对")
    return path


def kind_of(path: Path) -> str:
    if path.is_dir():
        return "文件夹"
    suf = path.suffix.lower()
    if suf in {".md", ".txt"}:
        return "笔记"
    if suf in {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"}:
        return "图片"
    return "文件"


def human_size(n: int) -> str:
    if n < 1024:
        return f"{n} B"
    if n < 1024 * 1024:
        return f"{n / 1024:.1f} KB"
    return f"{n / 1024 / 1024:.1f} MB"


def display_name(filename: str) -> str:
    lower = filename.lower()
    for ext in (".mind.mmd", ".flow.mmd", ".md"):
        if len(filename) > len(ext) and lower.endswith(ext):
            return filename[: -len(ext)]
    return filename


def _han_start(text: str) -> bool:
    for ch in text:
        if ch.isspace():
            continue
        code = ord(ch)
        return (
            0x3400 <= code <= 0x4DBF
            or 0x4E00 <= code <= 0x9FFF
            or 0xF900 <= code <= 0xFAFF
            or 0x20000 <= code <= 0x2A6DF
        )
    return False


CN_DIGIT = {"零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
CN_UNIT = {"十": 10, "百": 100, "千": 1000}
CN_RUN = re.compile("[零〇一二两三四五六七八九十百千万]+")


def cn_number(text: str) -> str:
    """中文数字转成阿拉伯数字：十二 → 12、一百零五 → 105、二〇二六 → 2026。与电脑上的规则一致。"""
    if not any(ch in "十百千万" for ch in text):
        return "".join(str(CN_DIGIT[ch]) for ch in text)
    total = section = digit = 0
    for ch in text:
        if ch in CN_DIGIT:
            digit = CN_DIGIT[ch]
        elif ch == "万":
            total = (total + (section + digit or 1)) * 10000
            section = digit = 0
        else:
            section += (digit or 1) * CN_UNIT[ch]
            digit = 0
    return str(total + section + digit)


def sortable_name(text: str) -> str:
    text = "".join(chr(ord(ch) - 0xFF10 + 48) if "０" <= ch <= "９" else ch for ch in text)
    return CN_RUN.sub(lambda m: cn_number(m.group(0)), text)


def name_key(filename: str) -> tuple:
    """与电脑一致：数字、字母开头在汉字前；数字（含中文数字、全角数字）按数值比；其余不区分大小写。"""
    original = display_name(filename)
    shown = sortable_name(original)
    parts: list[tuple] = []
    chunk: list[str] = []
    digits = False

    def flush() -> None:
        nonlocal chunk, digits
        if not chunk:
            return
        text = "".join(chunk)
        parts.append((0, int(text)) if digits else (1, text.casefold()))
        chunk = []

    for ch in shown:
        is_digit = ch.isdecimal() and ord(ch) < 128
        if chunk and is_digit != digits:
            flush()
        digits = is_digit
        chunk.append(ch)
    flush()
    return (1 if _han_start(original) else 0, tuple(parts))


def load_order(lib_root: Path) -> dict[str, list[str]]:
    path = lib_root / ".ttnote" / "config" / "order.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, UnicodeError):
        return {}
    if not isinstance(data, dict):
        return {}
    order: dict[str, list[str]] = {}
    for key, value in data.items():
        if isinstance(key, str) and isinstance(value, list):
            order[key] = [item for item in value if isinstance(item, str)]
    return order


SORT_KEYS = {"name", "modified", "created", "custom"}
# 电脑上还没保存过排序方式（旧版本）时按自定义顺序，与以前一致
DEFAULT_SORT = ("custom", False)


def load_sort(lib_root: Path) -> tuple[str, bool]:
    """电脑上选的排序方式（.ttnote/config/sort.json）：名称、修改时间、创建时间或自定义，以及是否降序。"""
    path = lib_root / ".ttnote" / "config" / "sort.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, UnicodeError):
        return DEFAULT_SORT
    if not isinstance(data, dict) or data.get("key") not in SORT_KEYS:
        return DEFAULT_SORT
    return data["key"], data.get("desc") is True


def _stamp(value: object) -> tuple[int, int] | None:
    if not isinstance(value, dict):
        return None
    created, modified = value.get("created"), value.get("modified")
    if not isinstance(created, int) or not isinstance(modified, int):
        return None
    return created, modified


def load_times(lib_root: Path) -> dict[str, tuple[int, int]]:
    """电脑记下的创建时间和修改时间（毫秒，.ttnote/config/times.json）。同步、检出会改掉文件自己的时间，不能用。
    整体读不出来时（Git 合并留下冲突标记等）逐行读，同一文件取最早的创建时间和最晚的修改时间。"""
    path = lib_root / ".ttnote" / "config" / "times.json"
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeError):
        return {}
    try:
        data = json.loads(text)
        items = list(data.items()) if isinstance(data, dict) else []
    except json.JSONDecodeError:
        items = []
        for line in text.splitlines():
            line = line.strip().rstrip(",")
            if not line.startswith('"'):
                continue
            try:
                items.extend(json.loads("{" + line + "}").items())
            except json.JSONDecodeError:
                continue
    times: dict[str, tuple[int, int]] = {}
    for key, value in items:
        stamp = _stamp(value)
        if not isinstance(key, str) or stamp is None:
            continue
        old = times.get(key)
        times[key] = stamp if old is None else (min(old[0], stamp[0]), max(old[1], stamp[1]))
    return times


def entry_times(path: Path, rel: str, times: dict[str, tuple[int, int]]) -> tuple[int, int]:
    """(创建, 修改) 毫秒。文件夹的修改时间取其中最近修改的文件；没有记录时用文件自己的修改时间。"""
    try:
        own = int(path.stat().st_mtime * 1000)
    except OSError:
        own = 0
    created, modified = times.get(rel, (own, own))
    if path.is_dir():
        prefix = rel + "/"
        inner = [m for k, (_, m) in times.items() if k.startswith(prefix)]
        modified = max(inner) if inner else created
    return created, modified


def sort_children(
    children: list[Path],
    rel: str,
    order: dict[str, list[str]],
    sort: tuple[str, bool] = DEFAULT_SORT,
    times: dict[str, tuple[int, int]] | None = None,
) -> list[Path]:
    """与电脑一致：文件夹在前。自定义时 order.json 里列出的按该顺序，没列出的按名称排在后面，不分升降序；
    按时间排时时间相同的按名称升序。"""
    key, desc = sort

    def first_dirs(p: Path) -> int:
        return 0 if p.is_dir() else 1

    by_name = sorted(children, key=lambda p: name_key(p.name))
    if key == "custom":
        rank = {name: i for i, name in enumerate(order.get(rel, []))}
        return sorted(by_name, key=lambda p: (first_dirs(p), rank.get(p.name, 10**9)))
    if key == "name":
        return sorted(sorted(by_name, key=lambda p: name_key(p.name), reverse=desc), key=first_dirs)
    which = 1 if key == "modified" else 0
    times = times or {}

    def at(p: Path) -> int:
        child_rel = f"{rel}/{p.name}" if rel else p.name
        return entry_times(p, child_rel, times)[which]

    return sorted(sorted(by_name, key=at, reverse=desc), key=first_dirs)


def file_meta(path: Path, modified_ms: int | None = None) -> tuple[str, str]:
    st = path.stat()
    when = datetime.fromtimestamp(modified_ms / 1000 if modified_ms else st.st_mtime).strftime("%Y-%m-%d %H:%M")
    return human_size(st.st_size), when


def trash_days(lib_root: Path) -> int:
    path = lib_root / ".ttnote" / "config" / "retention.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, UnicodeError):
        return DEFAULT_TRASH_DAYS
    n = data.get("trashDays", DEFAULT_TRASH_DAYS) if isinstance(data, dict) else DEFAULT_TRASH_DAYS
    if isinstance(n, bool) or not isinstance(n, int) or n < 0:
        return DEFAULT_TRASH_DAYS
    return n


def parse_day(text: str) -> date | None:
    if not DAY_RE.match(text):
        return None
    y, m, d = (int(p) for p in text.split("-"))
    try:
        return date(y, m, d)
    except ValueError:
        return None


def prune_trash(lib_root: Path, days: int, today: date | None = None) -> None:
    if days <= 0:
        return
    trash = lib_root / TRASH
    if not trash.is_dir():
        return
    today = today or date.today()
    for day_dir in list(trash.iterdir()):
        deleted = parse_day(day_dir.name)
        if deleted is None or not day_dir.is_dir():
            continue
        if (today - deleted).days > days:
            shutil.rmtree(day_dir, ignore_errors=True)
    if trash.is_dir() and not any(trash.iterdir()):
        trash.rmdir()


def left_label(days: int, deleted: date, today: date | None = None) -> tuple[str, bool]:
    if days <= 0:
        return "不自动清理", False
    today = today or date.today()
    left = days - (today - deleted).days
    if left <= 0:
        return "即将清理", True
    return f"{left} 天后清理", left <= 7


class TrashItem:
    def __init__(self, stamp: str, name: str, rel: str, path: Path, deleted: date):
        self.stamp = stamp
        self.name = name
        self.rel = rel
        self.path = path
        self.deleted = deleted


def trash_items(lib_root: Path) -> list[TrashItem]:
    trash = lib_root / TRASH
    if not trash.is_dir():
        return []
    found = []
    for day_dir in trash.iterdir():
        deleted = parse_day(day_dir.name)
        if deleted is None or not day_dir.is_dir():
            continue
        for time_dir in day_dir.iterdir():
            if not time_dir.is_dir() or not TIME_RE.match(time_dir.name):
                continue
            for dirpath, dirnames, filenames in os.walk(time_dir):
                base = Path(dirpath)
                dirnames[:] = [name for name in dirnames if not name.startswith(".")]
                leaves: list[Path] = []
                if not dirnames and not filenames and base != time_dir:
                    leaves.append(base)
                leaves.extend(base / name for name in filenames if not name.startswith("."))
                for child in leaves:
                    try:
                        if not inside(lib_root, child.resolve()):
                            continue
                    except OSError:
                        continue
                    rel = child.relative_to(time_dir).as_posix()
                    stamp = f"{day_dir.name}/{time_dir.name}/{rel}"
                    found.append(TrashItem(stamp, child.name, rel, child, deleted))
    found.sort(key=lambda item: (item.deleted, item.stamp), reverse=True)
    return found


def trash_item(lib_root: Path, stamp: str) -> TrashItem:
    parts = [p for p in stamp.replace("\\", "/").split("/") if p not in ("", ".")]
    if len(parts) < 3 or parse_day(parts[0]) is None or not TIME_RE.match(parts[1]):
        raise PermissionError("路径不对")
    if any(p == ".." or p.startswith(".") for p in parts):
        raise PermissionError("路径不对")
    path = child_in(lib_root / TRASH, "/".join(parts))
    if not path.exists():
        raise FileNotFoundError("找不到")
    rel = path.relative_to((lib_root / TRASH / parts[0] / parts[1]).resolve()).as_posix()
    return TrashItem("/".join(parts), path.name, rel, path, parse_day(parts[0]) or date.today())


def move_to_trash(lib_root: Path, src: Path, now: datetime | None = None) -> Path:
    now = now or datetime.now()
    rel = src.resolve().relative_to(lib_root.resolve()).as_posix()
    day = now.strftime("%Y-%m-%d")
    tim = now.strftime("%H%M%S")
    dest = lib_root / TRASH / day / tim / rel
    n = 2
    while dest.exists():
        dest = lib_root / TRASH / day / f"{tim}-{n}" / rel
        n += 1
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(src), str(dest))
    return dest


def restored_name(name: str) -> str:
    dot = name.rfind(".")
    if dot > 0:
        return f"{name[:dot]} (恢复){name[dot:]}"
    return f"{name} (恢复)"


def restore_dest(lib_root: Path, item: TrashItem) -> Path:
    dest = (lib_root / item.rel).resolve()
    base = lib_root.resolve()
    if dest != base and base not in dest.parents and dest != base:
        raise PermissionError("路径不对")
    while dest.exists():
        dest = dest.with_name(restored_name(dest.name))
    return dest


def restore_item(lib_root: Path, item: TrashItem) -> Path:
    dest = restore_dest(lib_root, item)
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(item.path), str(dest))
    cleanup_empty(item.path.parent, lib_root)
    return dest


def cleanup_empty(path: Path, stop: Path) -> None:
    stop = stop.resolve()
    while path.exists() and path.resolve() != stop and path.is_dir() and not any(path.iterdir()):
        parent = path.parent
        path.rmdir()
        path = parent


def remove_tree(path: Path) -> None:
    if path.is_dir() and not path.is_symlink():
        shutil.rmtree(path)
    else:
        path.unlink()


def read_users(path: str | None = None) -> list[str]:
    try:
        text = Path(path or PASSWD).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return []
    users = []
    for line in text.splitlines():
        if not line or line.startswith("#") or ":" not in line:
            continue
        users.append(line.split(":", 1)[0])
    return users


def validate_username(name: str) -> str:
    if not name or name != name.strip():
        return "请填写用户名"
    if any(ch in name for ch in " :\r\n\t") or len(name) > 255:
        return "用户名不能有空格或冒号"
    return ""


def account_add_error(name: str, password: str, again: str, existing: list[str]) -> str:
    err = validate_username(name)
    if err:
        return err
    if name in existing:
        return "已经有这个用户名"
    return password_error(password, again)


def account_pass_error(name: str, current: str, old: str, password: str, again: str, existing: list[str], old_ok: bool) -> str:
    if name not in existing:
        return "没有这个账号"
    if name == current:
        if not old:
            return "请填写当前密码"
        if not old_ok:
            return "当前密码不正确"
    return password_error(password, again)


def account_drop_error(name: str, current: str, existing: list[str]) -> str:
    if name == current:
        return "不能删除正在登录的账号"
    if name not in existing:
        return "没有这个账号"
    if len(existing) <= 1:
        return "不能删除最后一个账号"
    return ""


def password_error(password: str, again: str) -> str:
    if not password:
        return "请填写新密码"
    if "\n" in password or "\r" in password or "\x00" in password:
        return "密码不能换行"
    if password != again:
        return "两次密码不一致"
    return ""


def htpasswd_bin() -> str:
    if Path("/usr/bin/htpasswd").exists():
        return "/usr/bin/htpasswd"
    return "htpasswd"


def run_htpasswd(args: list[str], secret: str = "") -> tuple[int, str]:
    done = subprocess.run([htpasswd_bin(), *args], capture_output=True, text=True, timeout=5, check=False)
    err = (done.stderr or done.stdout or "").strip()
    if secret and secret in err:
        err = "htpasswd 失败"
    return done.returncode, err


def verify_password(user: str, password: str, path: str | None = None) -> bool:
    code, _ = run_htpasswd(["-vb", path or PASSWD, user, password], password)
    return code == 0


def save_password(user: str, password: str, path: str | None = None) -> tuple[bool, str]:
    target = path or PASSWD
    flag = "-b" if Path(target).exists() else "-bc"
    code, err = run_htpasswd([flag, target, user, password], password)
    return code == 0, err or "没能保存账号"


def delete_password(user: str, path: str | None = None) -> tuple[bool, str]:
    code, err = run_htpasswd(["-D", path or PASSWD, user])
    return code == 0, err or "没能删除账号"


SESSION_COOKIE = "cabinet_session"
SESSION_TTL = 14 * 24 * 3600


def load_session_secret() -> bytes:
    key = secrets.token_bytes(32)
    if os.name != "posix":
        return key
    path = Path("/var/lib/notes-cabinet/session.key")
    try:
        if path.is_file():
            data = path.read_bytes()
            if len(data) >= 32:
                return data[:32]
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(key)
        os.chmod(path, 0o600)
    except OSError:
        return key
    return key


SESSION_SECRET = load_session_secret()


def issue_session(user: str, secret: bytes | None = None, now: int | None = None) -> str:
    key = SESSION_SECRET if secret is None else secret
    exp = int(time.time() if now is None else now) + SESSION_TTL
    raw = base64.urlsafe_b64encode(user.encode("utf-8")).decode("ascii").rstrip("=")
    body = f"{raw}.{exp}"
    sig = hmac.new(key, body.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{body}.{sig}"


def session_user(token: str, secret: bytes | None = None, now: int | None = None) -> str:
    parts = token.split(".")
    if len(parts) != 3 or not parts[0] or not parts[1] or not parts[2]:
        return ""
    key = SESSION_SECRET if secret is None else secret
    body = f"{parts[0]}.{parts[1]}"
    sig = hmac.new(key, body.encode("ascii"), hashlib.sha256).hexdigest()
    try:
        if not secrets.compare_digest(sig, parts[2]):
            return ""
        exp = int(parts[1])
    except (TypeError, ValueError):
        return ""
    if exp < int(time.time() if now is None else now):
        return ""
    try:
        user = base64.urlsafe_b64decode(parts[0] + "=" * (-len(parts[0]) % 4)).decode("utf-8")
    except (ValueError, UnicodeDecodeError):
        return ""
    if not user or len(user) > 255 or any(ch in user for ch in " :\r\n"):
        return ""
    return user


def session_cookie(token: str) -> str:
    return (
        f"{SESSION_COOKIE}={token}; Path={PREFIX}; HttpOnly; Secure; SameSite=Strict; Max-Age={SESSION_TTL}"
    )


def cookie_value(header: str, name: str) -> str:
    for part in header.split(";"):
        key, _, value = part.strip().partition("=")
        if key == name:
            return value
    return ""


def basic_pair(header: str) -> tuple[str, str]:
    if not header.startswith("Basic "):
        return "", ""
    try:
        raw = base64.b64decode(header.split(" ", 1)[1]).decode("utf-8")
        user, password = raw.split(":", 1)
    except (ValueError, UnicodeDecodeError):
        return "", ""
    return user, password


def accepts_html(header: str) -> bool:
    return "text/html" in header.lower()


def safe_next(raw: str) -> str:
    raw = raw.strip()
    if not raw.startswith("/") or raw.startswith("//") or "\\" in raw or "\n" in raw or "\r" in raw:
        return PREFIX + "/"
    parsed = urlparse(raw)
    if parsed.scheme or parsed.netloc:
        return PREFIX + "/"
    path = parsed.path or PREFIX + "/"
    if path != PREFIX and not path.startswith(PREFIX + "/"):
        return PREFIX + "/"
    if path.rstrip("/") == PREFIX + "/login":
        return PREFIX + "/"
    return path + (f"?{parsed.query}" if parsed.query else "")


def login_form_error(user: str, password: str) -> str:
    if not user.strip():
        return "请填写用户名"
    if user != user.strip() or any(ch in user for ch in " :\r\n"):
        return "账号或密码不对"
    if not password:
        return "请填写密码"
    return ""


LOGIN_PAGE = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>登录 · Spark 笔记柜</title>
<style>{style}</style>
</head>
<body>
<main id="gate">
  <div class="entry"><div class="lake">""" + LANDSCAPE + BRAND + """</div>
  <section>
  <h1>登录笔记柜</h1>
  <p>用同步账号进入你的笔记</p>
  <form method="post" action="{prefix}/login">
    <input type="hidden" name="next" value="{nxt}">
    <label class="field">用户名
      <input name="user" type="text" autocomplete="username" spellcheck="false" value="{user}"{user_focus}>
    </label>
    <label class="field">密码
      <input name="password" type="password" autocomplete="current-password"{pass_focus}>
    </label>
    {err}
    <button class="go primary" type="submit">登录</button>
    <small>账号与电脑、手机同步共用</small>
  </form>
  </section></div>
</main>
</body>
</html>
"""


def login_page(error: str, user: str, nxt: str) -> str:
    err = f"<p class='gate-err' role='alert'>{e(error)}</p>" if error else ""
    return LOGIN_PAGE.format(
        style=STYLE, prefix=PREFIX, nxt=e(nxt), user=e(user), err=err,
        user_focus="" if error else " autofocus", pass_focus=" autofocus" if error else "",
    )


def page(title: str, body: str) -> bytes:
    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{e(title)} · Spark 笔记柜</title>
<style>{STYLE}</style>
<script src="{PREFIX}/cabinet.js" defer></script></head>
<body>
{SPRITE}
<div id="frame">{body}</div>
<div id="menu" hidden></div>
<dialog id="help" aria-label="使用说明">
  <h2>使用笔记柜</h2>
  <p>切换笔记库后，按 Ctrl K 在当前文件夹里搜索文件名。点文件查看内容，可切换 Markdown 预览和原文。</p>
  <p>请在桌面端创建和编辑笔记，在书架里管理电子书。笔记库和书架有各自的回收站。</p>
  <form method="dialog"><button>知道了</button></form>
</dialog>
</body></html>""".encode("utf-8")


def qurl(path: str, **kwargs: str) -> str:
    parts = []
    for key, value in kwargs.items():
        if value is None or value == "":
            continue
        parts.append(f"{quote(key, safe='')}={quote(value, safe='')}")
    return path + (("?" + "&".join(parts)) if parts else "")


def browse(lib: str, rel: str = "", query: str = "") -> str:
    return qurl(PREFIX + "/", lib=lib, p=rel, q=query)


def hidden(token: str, **fields: str) -> str:
    bits = [f"<input type='hidden' name='token' value='{e(token)}'>"]
    for key, value in fields.items():
        bits.append(f"<input type='hidden' name='{e(key)}' value='{e(value)}'>")
    return "".join(bits)


def icon(name: str) -> str:
    return f"<svg class='i icon-{name}' aria-hidden='true'><use href='#ic-{name}'/></svg>"


def tool(command: str, glyph: str, label: str, cls: str = "") -> str:
    return (
        f"<button type='button' class='ic {cls}' data-action='{command}' "
        f"title='{e(label)}' aria-label='{e(label)}'>{icon(glyph)}</button>"
    )


def link(url: str, text: str, cls: str = "", glyph: str = "", title: str = "") -> str:
    extra = f" title='{e(title)}' aria-label='{e(title)}'" if title else ""
    return f"<a href='{e(url)}' class='{cls}'{extra}>{icon(glyph) if glyph else ''}{e(text)}</a>"


def file_icon(path: Path) -> str:
    if path.is_dir():
        glyph = "folder3"
    elif kind_of(path) == "图片":
        glyph = "image"
    else:
        glyph = {".csv": "table", ".md": "md", ".txt": "doc", ".json": "code"}.get(path.suffix.lower(), "file")
    cls = "sheet" if glyph == "table" else glyph
    return f"<span class='fileicon {cls}'>{icon(glyph)}</span>"


def crumbs(lib: str, rel: str) -> str:
    bits = ["<span>笔记库</span>"]
    parts = [part for part in rel.split("/") if part]
    for i, label in enumerate([lib_label(lib)[0], *parts]):
        if i < len(parts):
            bits.append(link(browse(lib, "/".join(parts[:i])), label, "ell", title=label))
        else:
            bits.append(f"<strong class='ell' title='{e(label)}'>{e(label)}</strong>")
    return icon("chev").join(bits)


def rail(user: str, libs: list[str], current: str, view: str, loose_n: int, trash_n: int, shelf_n: int) -> str:
    def drawer(url: str, label: str, glyph: str, active: bool, count: int = 0, title: str = "") -> str:
        badge = f"<span class='badge'>{count}</span>" if count else ""
        attrs = "class='drawer active' aria-current='page'" if active else "class='drawer'"
        return (
            f"<a href='{e(url)}' title='{e(title or label)}' {attrs}>"
            f"{icon(glyph)}<span class='grow'>{e(label)}</span>{badge}</a>"
        )

    rows = ["<h2>笔记库</h2>"]
    for name in libs:
        label, sub = lib_label(name)
        rows.append(drawer(browse(name), label, "notebook", view == "lib" and name == current, title=sub))
    rows.append("<div class='sect'></div><h2>云端管理</h2>")
    rows.append(drawer(qurl(PREFIX + "/shelf", lib=current), "书架", "open", view == "shelf", shelf_n))
    if current:
        rows.append(drawer(qurl(PREFIX + "/trash", lib=current), "回收站", "trash", view == "trash", trash_n,
                           f"{lib_label(current)[0]}的回收站"))
    rows.append(drawer(qurl(PREFIX + "/loose", lib=current), "未归库", "inbox", view == "loose", loose_n))
    accounts = qurl(PREFIX + "/accounts", lib=current)
    rows.append(drawer(accounts, "账号管理", "people", view == "accounts"))
    return (
        f"<aside id='side'>{BRAND}<nav id='rail' aria-label='主导航'>{''.join(rows)}</nav>{LANDSCAPE}"
        f"<div id='profile'><a href='{e(accounts)}' class='profile' title='{e(user)}'>"
        f"<span class='avatar'>{e(user[:1].upper())}</span><span class='grow'><strong class='ell'>{e(user)}</strong>"
        f"<small>当前登录</small></span>{icon('chev')}</a></div></aside>"
        "<button id='shade' type='button' data-action='nav' aria-label='关闭侧栏' hidden></button>"
    )


def shell(user: str, libs: list[str], current: str, view: str, loose_n: int, trash_n: int, main: str,
          shelf_n: int = 0, rel: str = "", query: str = "", listing: bool = False) -> str:
    navigation = rail(user, libs, current, view, loose_n, trash_n, shelf_n)
    labels = {"shelf": "云端书架", "trash": "回收站", "loose": "未归库", "accounts": "账号管理"}
    if view == "lib":
        trail = crumbs(current, rel)
    else:
        trail = f"云端管理{icon('chev')}<strong>{labels[view]}</strong>"
    search = ""
    if listing:
        library = view == "lib"
        label = "搜索当前文件夹" if library else "搜索书名"
        url = PREFIX + ("/" if library else "/shelf")
        search = (
            f"<form class='searchbox' method='get' action='{url}' role='search'>"
            f"<input type='hidden' name='lib' value='{e(current)}'><input type='hidden' name='p' value='{e(rel)}'>"
            f"<button type='submit' aria-label='搜索'>{icon('search')}</button>"
            f"<input name='q' id='search' value='{e(query)}' placeholder='{label}' aria-label='{label}'>"
            f"<kbd>Ctrl K</kbd>{tool('clear', 'close', '清空搜索')}</form>"
        )
    return (
        f"{navigation}<main id='main'><header id='top'>{tool('nav', 'sidebar', '切换侧栏')}"
        f"<span class='sep'></span><nav class='crumbs' aria-label='当前位置'>{trail}</nav>"
        f"<span class='grow'></span>{search}{tool('refresh', 'sync', '刷新列表')}{tool('help', 'help', '使用说明')}"
        f"</header><div id='workspace'><section id='list'>{main}</section>"
        "<aside id='detail' hidden aria-label='文件预览'></aside></div></main>"
    )


FOLDER_ICONS = frozenset("folder brief peak open nib lamp star sparkle target cal gear chat image notebook mind tag".split())
FOLDER_DEFAULTS = (
    ("工作|项目|办公|会议", "brief"), ("旅行|旅游|出行|游记", "peak"),
    ("读书|阅读|学习|课程", "open"), ("生活|随笔|日记|写作", "nib"), ("灵感|创意|想法", "lamp"),
)


def folder_styles(lib_root: Path) -> dict:
    path = lib_root / ".ttnote" / "config" / "folder-styles.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError):
        return {}
    return data if isinstance(data, dict) else {}


def folder_stamp(key: str, styles: dict) -> str:
    item = styles.get(key)
    glyph, color = "folder", 5
    if (isinstance(item, dict) and isinstance(item.get("icon"), str) and item["icon"] in FOLDER_ICONS
            and type(item.get("color")) is int and 0 <= item["color"] < 6):
        glyph, color = item["icon"], item["color"]
    else:
        for i, (pattern, name) in enumerate(FOLDER_DEFAULTS):
            if re.search(pattern, key.rsplit("/", 1)[-1]):
                glyph, color = name, i
                break
    return f"<span class='stamp c{color}'>{icon('style-' + glyph)}</span>"


def library_main(root: Path, lib: str, rel: str, query: str) -> str:
    assert_note_rel(lib, rel)
    lib_root = library_dir(root, lib)
    folder = child_in(lib_root, rel)
    if not folder.is_dir():
        raise FileNotFoundError("找不到")
    children = []
    for child in folder.iterdir():
        try:
            if not inside(lib_root, child.resolve()):
                continue
        except OSError:
            continue
        if child.name.startswith(".") or (lib == ROOT_LIB and child.name == SPARK):
            continue
        children.append(child)
    times = load_times(lib_root)
    children = sort_children(children, rel, load_order(lib_root), load_sort(lib_root), times)
    if query:
        children = [c for c in children if query in c.name]
    _, sub = lib_label(lib)
    if not children:
        if query:
            return "<p class='empty'><strong>没有匹配的文件</strong>" + link(browse(lib, rel), "清空搜索", "go line") + "</p>"
        if rel:
            return "<p class='empty'><strong>这个文件夹是空的</strong>" + link(back_parent(lib, rel), "返回上一级", "go line") + "</p>"
        return f"<p class='empty'><strong>这个库还是空的</strong>在电脑上把笔记上传到 {e(sub)} 之后，文件会出现在这里。浏览器里不能新建笔记。</p>"

    dirs, docs = [], []
    styles = folder_styles(lib_root)
    for child in children:
        key = child.relative_to(lib_root).as_posix()
        trash = qurl(PREFIX + "/confirm", action="trash", lib=lib, p=key)
        name = e(child.name)
        more = tool("more", "dotmenu", f"{child.name} 的操作")
        if child.is_dir():
            try:
                count = sum(1 for entry in child.iterdir() if not entry.name.startswith(".") and not entry.is_symlink())
                count_text = f"<small>{count} 项</small>"
            except OSError:
                count_text = ""
            dirs.append(
                f"<div class='tile' data-trash='{e(trash)}'>"
                f"<a class='dir' href='{e(browse(lib, key))}' title='{name}'>{folder_stamp(key, styles)}"
                f"<span class='grow'><b>{name}</b>{count_text}</span></a>{more}</div>"
            )
            continue
        url = qurl(PREFIX + "/open", lib=lib, p=key)
        size, modified = file_meta(child, times.get(key, (0, 0))[1])
        docs.append(
            f"<div class='tr item pickable' data-trash='{e(trash)}'>"
            f"<a class='name' href='{e(url)}' title='{name}'>{file_icon(child)}<span class='ell'>{name}</span></a>"
            f"<span class='meta'>{modified}</span><span class='meta size'>{size}</span>{more}</div>"
        )

    tools = (
        f"<div class='toolbar'><div class='switch'>{tool('list', 'list', '列表视图', 'current')}"
        f"{tool('grid', 'grid', '网格视图')}</div><span class='sep'></span>{tool('panel', 'split', '切换预览栏')}</div>"
    ) if docs else ""
    body = ""
    if dirs:
        body += (
            f"<div class='section'><h2>文件夹</h2><small>{len(dirs)}</small><span class='grow'></span>{tools}</div>"
            f"<div class='foldertiles'>{''.join(dirs)}</div>"
        )
    if docs:
        body += (
            f"<div class='section'><h2>文件</h2><small>{len(docs)}</small><span class='grow'></span>"
            f"<label class='textbtn'>{icon('swap')}<select id='sort' aria-label='文件排序'>"
            "<option value='default'>默认顺序</option><option value='name'>按名称</option>"
            f"<option value='modified'>最近修改</option></select></label>{'' if dirs else tools}</div>"
            "<div id='files' class='table'><div class='tr th'><span>名称</span><span>修改时间</span>"
            f"<span class='size'>大小</span><span>操作</span></div>{''.join(docs)}</div>"
        )
    path = f"{sub.rstrip('/')}/{rel}" if rel else sub
    return body + f"<div class='path'>{icon('folder')}{e(path)}</div>"


IMAGE_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
               ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml"}


def note_file(root: Path, lib: str, rel: str) -> Path:
    assert_note_rel(lib, rel)
    path = child_in(library_dir(root, lib), rel)
    if not path.is_file():
        raise FileNotFoundError("找不到")
    return path


def file_url(lib: str, rel: str) -> str:
    return qurl(PREFIX + "/file", lib=lib, p=rel)


def markdown_preview(source: str, lib: str, rel: str) -> tuple[str, list[str]]:
    """只绘制常用块和行内标记。原始 HTML 按文本显示，图片仅加载同库的相对路径。"""
    def inline(s: str) -> str:
        return re.sub(r"\*\*([^*\n]+)\*\*|\x60([^\x60\n]+)\x60",
                      lambda m: f"<strong>{m[1]}</strong>" if m[1] else f"<code>{m[2]}</code>", e(s))

    lines = source.splitlines()
    tags = []
    if lines and lines[0] == "---" and "---" in lines[1:]:
        end = lines.index("---", 1)
        for i in range(1, end):
            if lines[i].startswith("tags:"):
                raw = lines[i][5:].strip().strip("[]")
                if raw:
                    tags = raw.split(",")
                else:
                    for line in lines[i + 1:end]:
                        if not line.lstrip().startswith("- "):
                            break
                        tags.append(line.lstrip()[2:])
                break
        lines = lines[end + 1:]
    out = []
    listing = ""
    fenced = False
    for line in lines:
        item = re.match(r"^\s*([-+*]|\d+[.])\s+(.+)", line) if not fenced else None
        kind = ("ol" if item[1].endswith(".") else "ul") if item else ""
        task = re.match(r"^\[([ xX])\]\s+(.+)", item[2]) if item else None
        if task:
            kind = ""
        if listing != kind:
            if listing:
                out.append(f"</{listing}>")
            if kind:
                out.append(f"<{kind}>")
            listing = kind
        if line.startswith(("\x60\x60\x60", "~~~")):
            out.append("</code></pre>" if fenced else "<pre><code>")
            fenced = not fenced
        elif fenced:
            out.append(e(line) + "\n")
        elif task:
            done = task[1] != " "
            out.append(f"<div class='task{' done' if done else ''}'><span class='box'>"
                       f"{icon('check') if done else ''}</span><span>{inline(task[2])}</span></div>")
        elif item:
            out.append(f"<li>{inline(item[2])}</li>")
        elif heading := re.match(r"^(#{1,6})\s+(.+)", line):
            level = min(6, max(2, len(heading[1])))
            out.append(f"<h{level}>{inline(heading[2])}</h{level}>")
        elif line.startswith("> "):
            out.append(f"<blockquote>{inline(line[2:])}</blockquote>")
        elif pic := re.fullmatch(r"!\[([^\]]*)\]\(([^)]+)\)", line.strip()):
            name = unquote(pic[2].strip("<>")).replace("\\", "/")
            if (not name.startswith("/") and ":" not in name and Path(name).suffix.lower() in IMAGE_TYPES
                    and not any(p.startswith(".") and p != "." for p in name.split("/"))):
                src = file_url(lib, (Path(rel).parent / name).as_posix())
                out.append(f"<img loading='lazy' src='{e(src)}' alt='{e(pic[1])}'>")
            else:
                out.append(f"<p>{e(line)}</p>")
        elif line.strip():
            out.append(f"<p>{inline(line)}</p>")
    if listing:
        out.append(f"</{listing}>")
    if fenced:
        out.append("</code></pre>")
    return "".join(out), [tag.strip(" \t'\"") for tag in tags if tag.strip()]


def open_main(root: Path, lib: str, rel: str, panel: bool = False) -> str:
    path = note_file(root, lib, rel)
    size, modified = file_meta(path, load_times(library_dir(root, lib)).get(rel, (0, 0))[1])
    suffix = path.suffix.lower()
    src = file_url(lib, rel)
    trash = qurl(PREFIX + "/confirm", action="trash", lib=lib, p=rel)
    tags, raw, extra = [], "", ""
    if suffix in IMAGE_TYPES:
        content = f"<img src='{e(src)}' alt='{e(path.name)}'>"
    elif suffix in {".md", ".txt", ".json", ".csv", ".log", ""}:
        with path.open("rb") as stream:
            data = stream.read(PREVIEW_LIMIT + 1)
        if len(data) > PREVIEW_LIMIT:
            extra = "<p class='note'>只显示了前面一部分。</p>"
        text = data[:PREVIEW_LIMIT].decode("utf-8", errors="replace")
        if suffix == ".md":
            content, tags = markdown_preview(text, lib, rel)
            raw = f"<pre class='raw' hidden>{e(text)}</pre>"
        else:
            content = f"<pre>{e(text)}</pre>"
    else:
        content = "<p class='note'>这个文件不能在页面里预览，请下载查看。</p>"
    chips = "".join(f"<span class='tag'># {e(t)}</span>" for t in tags)
    tabs = "<button class='tab current' data-action='formatted'>预览</button>"
    if raw:
        tabs += "<button class='tab' data-action='raw'>原文</button>"
    controls = (tool("expand", "expand", "切换全屏预览") + tool("close", "close", "关闭预览")
                if panel else link(back_parent(lib, rel), "返回", "back", "left"))
    return (
        f"<div class='previewbar'>{tabs}<span class='grow'></span><div class='icons'>{controls}</div></div>"
        f"<div class='reader'><article><h1>{e(path.stem if suffix == '.md' else path.name)}</h1>"
        f"<div class='docmeta'>{icon('cal')}<time>{e(modified)}</time>{chips or e(size)}</div>"
        f"{extra}<div class='prose'>{content}</div>{raw}</article></div>"
        f"<footer class='previewfooter'>{link(src, '下载文件', 'go primary grow', 'download')}"
        f"{link(trash, '', 'ic danger-hover', 'trash', '移入回收站')}</footer>"
    )


def heading(title: str, desc: str = "", actions: str = "") -> str:
    return f"<div class='heading'><div><h1>{e(title)}</h1><p>{e(desc)}</p></div>{actions}</div>"


def table(cls: str, cols: list[str], rows: list[str]) -> str:
    headers = "".join(f"<span>{e(col)}</span>" for col in cols)
    return f"<div class='table wide {cls}'><div class='tr th'>{headers}</div>{''.join(rows)}</div>"


def trash_main(root: Path, lib: str, shelf: bool = False) -> str:
    base = shelf_root(root) if shelf else library_dir(root, lib)
    days = trash_days(base)
    prune_trash(base, days)
    items = trash_items(base)
    keep = "不自动清理" if days <= 0 else f"保留 {days} 天"
    label = "书架" if shelf else lib_label(lib)[0]
    if shelf:
        actions = link(PREFIX + "/shelf", "返回书架", "go line", "left")
    else:
        options = "".join(
            f"<option value='{e(name)}'{' selected' if name == lib else ''}>{e(lib_label(name)[0])}</option>"
            for name in shown_libraries(root)
        )
        actions = f"<select id='bin' aria-label='回收站所属笔记库' class='go line'>{options}</select>"
        if items:
            actions += link(qurl(PREFIX + "/confirm", action="empty", lib=lib), "清空回收站", "go line danger", "trash")
    head = heading("书架回收站" if shelf else "回收站", f"{label}　·　{len(items)} 项　·　{keep}", actions)
    if not items:
        return head + "<p class='empty'><strong>回收站是空的</strong>移入回收站的内容会显示在这里。</p>"
    rows = []
    for item in items:
        remaining, soon = left_label(days, item.deleted, date.today())
        prefix = "shelf-" if shelf else ""
        restore = qurl(PREFIX + "/confirm", action=prefix + "restore", lib=lib, stamp=item.stamp)
        purge = qurl(PREFIX + "/confirm", action=prefix + "purge", lib=lib, stamp=item.stamp)
        folder = item.rel.rpartition("/")[0] or label
        rows.append(
            f"<div class='tr item'><div class='name'>{file_icon(item.path)}<span>{e(item.name)}</span></div>"
            f"<span class='addr'>{e(folder)}</span><span class='attr'>{item.deleted.isoformat()}</span>"
            f"<span class='attr{' soon' if soon else ''}'>{e(remaining)}</span>"
            f"<span class='ops'>{link(restore, '恢复', 'act', 'restore')}{link(purge, '彻底删除', 'danger')}</span></div>"
        )
    return head + table("bin", ["名称", "原位置", "删除日期", "剩余时间", "操作"], rows) + (
        "<p class='note'>恢复时若原位置有同名文件，系统会另存一份，保留原文件。</p>"
    )



def upload_time(path: Path) -> str:
    """“10月2日 20:11”，和原型图一致。"""
    when = datetime.fromtimestamp(path.stat().st_mtime)
    return f"{when.month}月{when.day}日 {when:%H:%M}"


SHELF_JS_PATH = PREFIX + "/shelf.js"

# 上传：可多选、逐个上传并显示进度；同名时问覆盖还是另存。脚本单独提供，页面的安全策略不允许内联脚本。
SHELF_JS = r"""(function () {
  var box = document.getElementById("upload");
  if (!box) return;
  var token = box.dataset.token;
  var prefix = box.dataset.prefix;
  var limit = Number(box.dataset.limit);
  var allowed = box.dataset.exts.split(",");
  var pick = document.getElementById("pick");
  var choose = document.getElementById("choose");
  var queue = document.getElementById("queue");
  var clash = document.getElementById("clash");
  var busy = false;

  function extOf(name) {
    var i = name.lastIndexOf(".");
    return i < 0 ? "" : name.slice(i).toLowerCase();
  }

  function size(n) {
    return n < 1048576 ? (n / 1024).toFixed(1) + " KB" : (n / 1048576).toFixed(1) + " MB";
  }

  function addRow(file) {
    var li = document.createElement("li");
    var name = document.createElement("span");
    name.className = "name";
    name.textContent = file.name + "（" + size(file.size) + "）";
    var bar = document.createElement("span");
    bar.className = "bar";
    bar.setAttribute("role", "progressbar");
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", "100");
    bar.setAttribute("aria-valuenow", "0");
    var fill = document.createElement("i");
    bar.appendChild(fill);
    var state = document.createElement("span");
    state.className = "state";
    li.appendChild(name);
    li.appendChild(bar);
    li.appendChild(state);
    queue.appendChild(li);
    var row = {
      set: function (text, percent) {
        state.textContent = text;
        if (percent != null) {
          fill.style.width = percent + "%";
          bar.setAttribute("aria-valuenow", String(Math.round(percent)));
        }
      },
      finish: function (kind, text) {
        li.className = kind;
        state.textContent = text;
        if (kind === "done") {
          fill.style.width = "100%";
          bar.setAttribute("aria-valuenow", "100");
        }
      },
    };
    row.set("等待上传", 0);
    return row;
  }

  function ask(name, alt) {
    return new Promise(function (resolve) {
      clash.querySelector("p").textContent = "书架里已经有「" + name + "」。";
      var over = clash.querySelector("[data-mode=overwrite]");
      var rename = clash.querySelector("[data-mode=rename]");
      var skip = clash.querySelector("[data-mode=skip]");
      rename.textContent = "另存为 " + alt;
      function done(mode) {
        clash.hidden = true;
        over.onclick = rename.onclick = skip.onclick = null;
        resolve(mode);
      }
      over.onclick = function () { done("overwrite"); };
      rename.onclick = function () { done("rename"); };
      skip.onclick = function () { done(null); };
      clash.hidden = false;
      rename.focus();
    });
  }

  function check(name) {
    return fetch(prefix + "/shelf/check?name=" + encodeURIComponent(name), { credentials: "same-origin" }).then(function (r) {
      return r.json().then(function (data) {
        if (!r.ok) throw new Error(data.error || "没能检查同名文件");
        return data;
      });
    });
  }

  function send(file, mode, row) {
    return new Promise(function (resolve, reject) {
      var form = new FormData();
      form.append("token", token);
      form.append("mode", mode);
      form.append("file", file, file.name);
      var xhr = new XMLHttpRequest();
      xhr.open("POST", prefix + "/shelf/upload");
      xhr.setRequestHeader("X-Requested-With", "spark-upload");
      xhr.upload.onprogress = function (ev) {
        if (!ev.lengthComputable) return;
        var percent = (ev.loaded / ev.total) * 100;
        row.set(percent >= 100 ? "处理中…" : Math.floor(percent) + "%", percent);
      };
      xhr.onerror = function () { reject(new Error("网络中断")); };
      xhr.onload = function () {
        var data = {};
        try { data = JSON.parse(xhr.responseText); } catch (err) { data = {}; }
        if (xhr.status === 200 && data.ok) resolve(data);
        else reject(new Error(data.error || "上传失败（" + xhr.status + "）"));
      };
      xhr.send(form);
    });
  }

  async function run(files) {
    busy = true;
    choose.disabled = true;
    queue.textContent = "";
    queue.hidden = false;
    var rows = files.map(addRow);
    var ok = 0;
    var failed = 0;
    for (var i = 0; i < files.length; i++) {
      var file = files[i];
      var row = rows[i];
      try {
        if (allowed.indexOf(extOf(file.name)) < 0) throw new Error("不支持的格式");
        if (file.size > limit) throw new Error("超过 300MB");
        row.set("检查中…", 0);
        var info = await check(file.name);
        var mode = "rename";
        if (info.exists) {
          mode = await ask(file.name, info.alt);
          if (!mode) {
            row.finish("skip", "已跳过");
            continue;
          }
        }
        row.set("0%", 0);
        await send(file, mode, row);
        row.finish("done", "已上传");
        ok++;
      } catch (err) {
        row.finish("bad", err.message);
        failed++;
      }
    }
    var sum = document.createElement("li");
    sum.className = "sum";
    sum.textContent = "完成：" + ok + " 本已上传" + (failed ? "，" + failed + " 本没成功" : "") + "。";
    queue.appendChild(sum);
    busy = false;
    choose.disabled = false;
    if (ok && !failed) setTimeout(function () { location.href = prefix + "/shelf"; }, 700);
    else if (ok) {
      var link = document.createElement("a");
      link.className = "act";
      link.href = prefix + "/shelf";
      link.textContent = " 刷新列表";
      sum.appendChild(link);
    }
  }

  choose.addEventListener("click", function () { if (!busy) pick.click(); });
  pick.addEventListener("change", function () {
    var files = Array.prototype.slice.call(pick.files);
    pick.value = "";
    if (files.length && !busy) run(files);
  });
})();
"""


def shelf_main(root: Path, token: str, query: str = "") -> str:
    items = shelf_books(root)
    total = sum(p.stat().st_size for p in items)
    exts = ",".join(sorted(BOOK_SUFFIXES))
    actions = (
        link(PREFIX + "/shelf/trash", "书架回收站", "go line", "trash")
        + f"<button class='go primary' type='button' id='choose'>{icon('upload')}上传书籍</button>"
    )
    head = heading("书架", f"spark-books　·　{len(items)} 本　·　{human_size(total)}", actions) + (
        f"<div id='upload' data-token='{e(token)}' data-prefix='{PREFIX}' data-limit='{BOOK_LIMIT}' data-exts='{e(exts)}'>"
        f"<input type='file' id='pick' multiple accept='{e(exts)}' hidden>"
        "<ul class='queue' id='queue' hidden aria-live='polite'></ul></div>"
        "<div class='modal' id='clash' hidden role='dialog' aria-modal='true' aria-labelledby='clash-t'><div class='box'>"
        "<h2 id='clash-t'>同名文件</h2><p></p>"
        "<div class='acts'><button type='button' data-mode='skip'>跳过</button>"
        "<button type='button' data-mode='overwrite'>覆盖（旧文件进回收站）</button>"
        "<button type='button' class='primary' data-mode='rename'>另存</button></div></div></div>"
        f"<script src='{SHELF_JS_PATH}'></script>"
    )
    hint = (
        "<p class='note'>支持 EPUB、TXT、MOBI、AZW3、PDF，单个文件不超过 300MB。阅读进度和读书笔记在手机上看。</p>"
    )
    if not items:
        return head + hint + "<p class='empty'><b>书架是空的</b>从这里或手机上传后，书会出现在这里。</p>"

    if query:
        items = [item for item in items if query.casefold() in item.name.casefold()]
        if not items:
            return head + "<p class='empty'>没有匹配的书籍" + link(PREFIX + "/shelf", "清空搜索", "go line") + "</p>"
    rows = []
    for item in items:
        rel = item.relative_to(root / BOOKS).as_posix()
        download = qurl(PREFIX + "/shelf/file", name=rel)
        trash = qurl(PREFIX + "/confirm", action="shelf-trash", name=rel)
        color = sum(map(ord, item.name)) % 6
        rows.append(
            f"<div class='tr item'><div class='name'><span aria-hidden='true' class='cover c{color}'>"
            f"{e(item.stem[:6])}</span><span>{e(item.name)}</span></div>"
            f"<span class='type'>{e(item.suffix[1:].upper())}</span>"
            f"<span class='attr'>{e(human_size(item.stat().st_size))}</span>"
            f"<span class='attr'>{e(upload_time(item))}</span><span class='ops'>"
            f"{link(download, '下载', 'act', 'download')}"
            f"{link(trash, '', 'ic danger-hover', 'trash', '移入回收站')}</span></div>"
        )
    return head + table("shelf", ["书名", "格式", "大小", "上传时间", "操作"], rows) + hint


def loose_main(root: Path) -> str:
    items = loose_entries(root)
    head = heading("未归库", f"WebDAV 根目录　·　{len(items)} 项")
    if not items:
        return head + "<p class='empty'>没有未归库文件</p>"
    rows = []
    for item in items:
        remove = qurl(PREFIX + "/confirm", action="loose", name=item.name)
        size, when = file_meta(item) if item.is_file() else ("—", "—")
        rows.append(
            f"<div class='tr item'><div class='name'>{file_icon(item)}<span>{e(item.name)}</span></div>"
            f"<span class='attr'>{e(when)}</span><span class='attr'>{e(size)}</span>"
            f"<span class='ops'>{link(remove, '彻底删除', 'danger')}</span></div>"
        )
    note = "<p class='notice alert'>这里的旧文件不属于任何笔记库。删除后无法恢复，也不会进入回收站。</p>"
    return head + note + table("others", ["名称", "修改时间", "大小", "操作"], rows)


def accounts_main(current: str) -> str:
    head = heading("账号管理", "笔记柜与 WebDAV 同步共用账号",
                   link(PREFIX + "/accounts/new", "添加账号", "go primary", "plus"))
    users = read_users()
    rows = []
    for name in users:
        self = name == current
        reset = qurl(PREFIX + "/accounts/password", user=name)
        actions = link(reset, "修改密码" if self else "重设密码", "act")
        if not self and len(users) > 1:
            actions += link(qurl(PREFIX + "/confirm", action="drop", user=name), "删除", "danger")
        flag = "<span class='flag'>当前账号</span>" if self else ""
        rows.append(
            f"<div class='tr item'><div class='name'><span class='avatar'>{e(name[:1].upper())}</span>"
            f"<span>{e(name)}</span>{flag}</div><span class='attr'>{'正在登录' if self else '可登录、可同步'}</span>"
            f"<span class='ops'>{actions}</span></div>"
        )
    hint = "<p class='note'>密码保存后不再显示。修改密码后，请在电脑和手机上分别更新各笔记库的同步密码。</p>"
    return head + table("accounts", ["用户名", "状态", "操作"], rows) + hint



def account_form(current: str, mode: str, user: str, error: str, token: str) -> str:
    self = mode == "pass" and user == current
    if mode == "add":
        title, sub = "添加账号", "新账号可以登录笔记柜，也可以在电脑和手机里填写"
        user_field = f"<label for='ac-user'>用户名<input id='ac-user' name='user' type='text' autocomplete='off' spellcheck='false' value='{e(user)}'></label>"
        old = ""
        action = "account-add"
    else:
        title = "改密码" if self else "重设密码"
        sub = user
        user_field = f"<input type='hidden' name='user' value='{e(user)}'>"
        old = (
            "<label for='ac-old'>当前密码<input id='ac-old' name='old' type='password' autocomplete='current-password'></label>"
            if self
            else ""
        )
        action = "account-pass"
    err = f"<p class='err'>{e(error)}</p>" if error else ""
    hint = "要先填对当前密码。" if self else "保存后页面不再显示密码。"
    return (
        f"<div class='top'><div><p><a class='back' href='{PREFIX}/accounts'>返回</a></p>"
        f"<h1>{title}<small>{e(sub)}</small></h1></div></div>"
        f"<form method='post' action='{PREFIX}/do'>"
        f"{hidden(token, action=action)}{user_field}{old}"
        "<label for='ac-new'>新密码<input id='ac-new' name='password' type='password' autocomplete='new-password'></label>"
        "<label for='ac-again'>再输一次<input id='ac-again' name='again' type='password' autocomplete='new-password'></label>"
        f"{err}<p class='note'>{hint}电脑和手机里已保存的密码不会跟着变。</p>"
        f"<div class='actions'><button class='go' type='submit'>{'添加' if mode == 'add' else '保存'}</button>"
        f"<a class='back' href='{PREFIX}/accounts'>取消</a></div></form>"
    )


def confirm_main(root: Path, action: str, lib: str, rel: str, stamp: str, name: str, user: str, current: str, token: str) -> str:
    if action == "shelf-trash":
        path = shelf_file(root, name)
        return (
            "<h1>移入回收站</h1>"
            f"<p class='ask'>把「{e(path.name)}」移入书架回收站？</p>"
            "<p class='note'>默认保留 30 天。读书笔记不会一起删除。</p>"
            f"<form class='actions' method='post' action='{PREFIX}/do'>{hidden(token, action='shelf-trash', name=name)}"
            "<button class='solid' type='submit'>移入回收站</button>"
            f"<a class='back' href='{PREFIX}/shelf'>返回</a></form>"
        )
    if action == "trash":
        assert_note_rel(lib, rel)
        lib_root = library_dir(root, lib)
        path = child_in(lib_root, rel)
        if not path.exists() or path.resolve() == lib_root:
            raise FileNotFoundError("找不到")
        days = trash_days(lib_root)
        folder = path.is_dir()
        ask = (
            f"文件夹「{e(path.name)}」和里面的内容会一起移入「{e(lib_label(lib)[0])}」的回收站。"
            if folder
            else f"把「{e(path.name)}」移入「{e(lib_label(lib)[0])}」的回收站？"
        )
        keep = "不会自动清理。" if days <= 0 else f"默认保留 {days} 天。"
        return (
            "<h1>移入回收站</h1>"
            f"<p class='ask'>{ask}</p><p class='note'>{keep}电脑里没改过的同一篇，下次同步会进电脑上的回收站。</p>"
            f"<form class='actions' method='post' action='{PREFIX}/do'>{hidden(token, action='trash', lib=lib, p=rel)}"
            "<button class='solid' type='submit'>移入回收站</button>"
            f"<a class='back' href='{back_parent(lib, rel)}'>返回</a></form>"
        )
    if action == "restore":
        lib_root = library_dir(root, lib)
        item = trash_item(lib_root, stamp)
        dest = (lib_root / item.rel).resolve()
        clash = dest.exists()
        ask = (
            f"「{e(item.rel)}」已经存在。恢复的这份会另存，不覆盖现在的文件。"
            if clash
            else f"把「{e(item.name)}」恢复到「{e(item.rel)}」？"
        )
        label = "另存一份" if clash else "恢复"
        return (
            f"<h1>{'原位置已有同名文件' if clash else '恢复'}</h1><p class='ask'>{ask}</p>"
            f"<form class='actions' method='post' action='{PREFIX}/do'>{hidden(token, action='restore', lib=lib, stamp=item.stamp)}"
            f"<button class='go' type='submit'>{label}</button>"
            f"<a class='back' href='{qurl(PREFIX + '/trash', lib=lib)}'>返回</a></form>"
        )
    if action == "purge":
        lib_root = library_dir(root, lib)
        item = trash_item(lib_root, stamp)
        return (
            "<h1>彻底删除</h1>"
            f"<p class='ask'>彻底删除「{e(item.name)}」？此操作不能恢复。</p>"
            f"<form class='actions' method='post' action='{PREFIX}/do'>{hidden(token, action='purge', lib=lib, stamp=item.stamp)}"
            "<button class='solid' type='submit'>彻底删除</button>"
            f"<a class='back' href='{qurl(PREFIX + '/trash', lib=lib)}'>返回</a></form>"
        )
    if action == "empty":
        library_dir(root, lib)
        return (
            "<h1>清空回收站</h1>"
            f"<p class='ask'>清空「{e(lib_label(lib)[0])}」的回收站？其中的笔记和附件都会被彻底删除。</p>"
            f"<form class='actions' method='post' action='{PREFIX}/do'>{hidden(token, action='empty', lib=lib)}"
            "<button class='solid' type='submit'>清空</button>"
            f"<a class='back' href='{qurl(PREFIX + '/trash', lib=lib)}'>返回</a></form>"
        )
    if action == "loose":
        path = loose_target(root, name)
        extra = "里面的内容会一起删掉。" if path.is_dir() else ""
        return (
            "<h1>彻底删除</h1>"
            f"<p class='ask'>彻底删除根目录上的「{e(path.name)}」？它不在任何一个库里，不会进回收站。{extra}</p>"
            f"<form class='actions' method='post' action='{PREFIX}/do'>{hidden(token, action='loose', name=path.name)}"
            "<button class='solid' type='submit'>彻底删除</button>"
            f"<a class='back' href='{PREFIX}/loose'>返回</a></form>"
        )
    if action == "drop":
        err = account_drop_error(user, current, read_users())
        if err:
            return f"<h1>删除账号</h1><p class='err'>{e(err)}</p><p><a class='back' href='{PREFIX}/accounts'>返回</a></p>"
        return (
            "<h1>删除账号</h1>"
            f"<p class='ask'>删除账号「{e(user)}」？之后不能用它登录笔记柜，也不能同步。笔记还在。</p>"
            f"<form class='actions' method='post' action='{PREFIX}/do'>{hidden(token, action='account-drop', user=user)}"
            "<button class='solid' type='submit'>删除</button>"
            f"<a class='back' href='{PREFIX}/accounts'>返回</a></form>"
        )
    if action == "shelf-restore":
        item = trash_item(shelf_root(root), stamp)
        return (
            "<h1>恢复</h1>"
            f"<p class='ask'>把「{e(item.name)}」放回书架？</p>"
            f"<form class='actions' method='post' action='{PREFIX}/do'>{hidden(token, action='shelf-restore', stamp=item.stamp)}"
            "<button class='solid' type='submit'>恢复</button>"
            f"<a class='back' href='{PREFIX}/shelf/trash'>返回</a></form>"
        )
    if action == "shelf-purge":
        item = trash_item(shelf_root(root), stamp)
        return (
            "<h1>彻底删除</h1>"
            f"<p class='ask'>彻底删除「{e(item.name)}」？此操作不能恢复。</p>"
            f"<form class='actions' method='post' action='{PREFIX}/do'>{hidden(token, action='shelf-purge', stamp=item.stamp)}"
            "<button class='solid' type='submit'>彻底删除</button>"
            f"<a class='back' href='{PREFIX}/shelf/trash'>返回</a></form>"
        )
    raise FileNotFoundError("找不到")


def back_parent(lib: str, rel: str) -> str:
    parent = str(Path(rel).parent.as_posix()) if rel else ""
    if parent == ".":
        parent = ""
    return browse(lib, parent)


class Handler(BaseHTTPRequestHandler):
    server_version = "notes-cabinet"
    user = ""

    def log_message(self, fmt: str, *args: object) -> None:
        return

    def cabinet_token(self) -> str:
        for part in self.headers.get("Cookie", "").split(";"):
            key, _, value = part.strip().partition("=")
            if key == "cabinet" and len(value) >= 16 and value.isascii():
                return value
        return secrets.token_urlsafe(18)

    def send_html(self, status: int, title: str, body: str, token: str) -> None:
        payload = page(title, body)
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self'; style-src 'unsafe-inline'")
        self.send_header("Set-Cookie", f"cabinet={token}; Path=/files; HttpOnly; Secure; SameSite=Strict")
        self.end_headers()
        self.wfile.write(payload)

    def send_bytes(self, status: int, content_type: str, payload: bytes, *, cache: bool = False) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "public, max-age=86400" if cache else "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(payload)

    def send_json(self, status: int, data: object) -> None:
        self.send_bytes(status, "application/json; charset=utf-8", json.dumps(data, ensure_ascii=False).encode("utf-8"))

    def redirect(self, location: str) -> None:
        self.send_response(303)
        self.send_header("Location", location)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def signed_in(self) -> bool:
        user, password = basic_pair(self.headers.get("Authorization", ""))
        if user and check_password(user, password):
            self.user = user
            return True
        name = session_user(cookie_value(self.headers.get("Cookie", ""), SESSION_COOKIE))
        if name and name in read_users():
            self.user = name
            return True
        return False

    def requested_next(self) -> str:
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or PREFIX
        if path == PREFIX + "/login":
            return safe_next(parse_qs(parsed.query).get("next", [""])[0])
        raw = parsed.path or PREFIX + "/"
        if parsed.query:
            raw += "?" + parsed.query
        return safe_next(raw)

    def send_login(self, error: str, user: str = "", nxt: str | None = None) -> None:
        target = self.requested_next() if nxt is None else nxt
        payload = login_page(error, user, target).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self'; style-src 'unsafe-inline'")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(payload)

    def show_login(self) -> None:
        nxt = self.requested_next()
        if self.signed_in():
            self.redirect(nxt)
            return
        self.send_login("", "", nxt)

    def submit_login(self) -> None:
        form = self.read_form() or {}
        user = form.get("user", [""])[0]
        password = form.get("password", [""])[0]
        nxt = safe_next(form.get("next", [""])[0])
        err = login_form_error(user, password)
        if not err and not check_password(user, password):
            err = "账号或密码不对"
        if err:
            self.send_login(err, user.strip(), nxt)
            return
        self.send_response(303)
        self.send_header("Location", nxt)
        self.send_header("Set-Cookie", session_cookie(issue_session(user.strip())))
        self.send_header("Content-Length", "0")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def require_user(self) -> bool:
        if self.signed_in():
            return True
        if accepts_html(self.headers.get("Accept", "")):
            self.send_login("")
            return False
        self.send_response(401)
        self.send_header("WWW-Authenticate", 'Basic realm="WebDAV"')
        self.send_header("Content-Length", "0")
        self.end_headers()
        return False

    def wrap(self, view: str, lib: str, main: str, rel: str = "", query: str = "", listing: bool = False) -> str:
        libs = shown_libraries(ROOT)
        current = lib if lib in libs else (libs[0] if libs else "")
        trash_n = 0
        if current:
            lib_root = library_dir(ROOT, current)
            days = trash_days(lib_root)
            prune_trash(lib_root, days)
            trash_n = len(trash_items(lib_root))
        return shell(self.user, libs, current, view, len(loose_entries(ROOT)), trash_n, main, len(shelf_books(ROOT)),
                     rel, query, listing)

    def do_GET(self) -> None:
        if urlparse(self.path).path == PREFIX + "/pine-lake.png" and PINE_ART.is_file():
            self.send_bytes(200, "image/png", PINE_ART.read_bytes(), cache=True)
            return
        if (urlparse(self.path).path.rstrip("/") or PREFIX) == PREFIX + "/login":
            self.show_login()
            return
        if not self.require_user():
            return
        token = self.cabinet_token()
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or PREFIX
        qs = parse_qs(parsed.query)
        lib = qs.get("lib", [""])[0]
        rel = qs.get("p", [""])[0]
        try:
            if path == PREFIX + "/cabinet.js":
                self.send_bytes(200, "application/javascript; charset=utf-8", CABINET_JS.encode("utf-8"))
                return
            if path == PREFIX + "/file":
                self.send_file(note_file(ROOT, lib, rel))
                return
            if path == PREFIX and not lib and "q" not in qs:
                libs = shown_libraries(ROOT)
                if libs:
                    self.redirect(browse(libs[0]))
                    return
            if path == PREFIX:
                query = qs.get("q", [""])[0]
                body = self.wrap("lib", lib, library_main(ROOT, lib, rel, query), rel, query, listing=True)
                title = lib_label(lib)[0] if lib in shown_libraries(ROOT) else "笔记柜"
                self.send_html(200, title, body, token)
                return
            if path == PREFIX + "/open":
                if qs.get("panel") == ["1"]:
                    self.send_json(200, {"preview": open_main(ROOT, lib, rel, panel=True)})
                    return
                body = self.wrap("lib", lib, open_main(ROOT, lib, rel), rel.rpartition("/")[0])
                self.send_html(200, rel.split("/")[-1] or "笔记", body, token)
                return
            if path == PREFIX + "/trash":
                body = self.wrap("trash", lib, trash_main(ROOT, lib))
                self.send_html(200, "回收站", body, token)
                return
            if path == PREFIX + "/shelf":
                query = qs.get("q", [""])[0]
                body = self.wrap("shelf", lib, shelf_main(ROOT, token, query), query=query, listing=True)
                self.send_html(200, "书架", body, token)
                return
            if path == PREFIX + "/shelf/trash":
                body = self.wrap("shelf", lib, trash_main(ROOT, lib, shelf=True))
                self.send_html(200, "书架回收站", body, token)
                return
            if path == PREFIX + "/shelf/file":
                self.send_file(shelf_file(ROOT, qs.get("name", [""])[0]))
                return
            if path == SHELF_JS_PATH:
                self.send_bytes(200, "application/javascript; charset=utf-8", SHELF_JS.encode("utf-8"))
                return
            if path == PREFIX + "/shelf/check":
                try:
                    self.send_json(200, check_shelf_name(ROOT, qs.get("name", [""])[0]))
                except PermissionError as err:
                    self.send_json(400, {"error": str(err)})
                return
            if path == PREFIX + "/loose":
                body = self.wrap("loose", lib, loose_main(ROOT))
                self.send_html(200, "未归库", body, token)
                return
            if path == PREFIX + "/accounts":
                body = self.wrap("accounts", lib, accounts_main(self.user))
                self.send_html(200, "账号", body, token)
                return
            if path == PREFIX + "/accounts/new":
                body = self.wrap("accounts", lib, account_form(self.user, "add", "", "", token))
                self.send_html(200, "添加账号", body, token)
                return
            if path == PREFIX + "/accounts/password":
                user = qs.get("user", [""])[0]
                if user not in read_users():
                    raise FileNotFoundError("没有这个账号")
                body = self.wrap("accounts", lib, account_form(self.user, "pass", user, "", token))
                self.send_html(200, "改密码", body, token)
                return
            if path == PREFIX + "/confirm":
                action = qs.get("action", [""])[0]
                main = confirm_main(
                    ROOT,
                    action,
                    lib,
                    rel,
                    qs.get("stamp", [""])[0],
                    qs.get("name", [""])[0],
                    qs.get("user", [""])[0],
                    self.user,
                    token,
                )
                view = "shelf" if action.startswith("shelf-") else ("accounts" if action == "drop" else ("loose" if action == "loose" else ("trash" if action in {"restore", "purge", "empty"} else "lib")))
                self.send_html(200, "确认", self.wrap(view, lib, main), token)
                return
            self.send_html(404, "找不到", self.wrap("lib", lib, "<h1>找不到</h1>"), token)
        except PermissionError:
            self.send_html(400, "路径不对", self.wrap("lib", "", "<h1>路径不对</h1>"), token)
        except FileNotFoundError as err:
            self.send_html(404, "找不到", self.wrap("lib", "", f"<h1>找不到</h1><p class='note'>{e(err)}</p>"), token)
        except OSError:
            self.send_html(404, "找不到", self.wrap("lib", "", "<h1>找不到</h1>"), token)

    def do_HEAD(self) -> None:
        self.do_GET()

    def read_form(self) -> dict[str, list[str]] | None:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length > 100_000:
            return None
        return parse_qs(self.rfile.read(length).decode("utf-8", errors="replace"))

    def token_ok(self, form: dict[str, list[str]], token: str) -> bool:
        cookie = ""
        for part in self.headers.get("Cookie", "").split(";"):
            key, _, value = part.strip().partition("=")
            if key == "cabinet":
                cookie = value
        given = form.get("token", [""])[0]
        return bool(cookie) and secrets.compare_digest(cookie, given) and secrets.compare_digest(cookie, token)

    def send_file(self, path: Path) -> None:
        with path.open("rb") as stream:
            self.send_response(200)
            self.send_header("Content-Type", IMAGE_TYPES.get(path.suffix.lower(), "application/octet-stream"))
            self.send_header("Content-Length", str(os.fstat(stream.fileno()).st_size))
            self.send_header("Content-Disposition", f"attachment; filename*=UTF-8''{quote(path.name)}")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "default-src 'none'; sandbox")
            self.end_headers()
            if self.command != "HEAD":
                shutil.copyfileobj(stream, self.wfile)

    def receive_book(self, token: str) -> None:
        # 页面上的脚本带这个头，按 JSON 回复；没有脚本的普通表单提交仍然跳回书架页
        script = self.headers.get("X-Requested-With") == "spark-upload"

        def fail(status: int, title: str, message: str) -> None:
            if script:
                self.send_json(status, {"error": message})
            else:
                self.send_html(status, title, self.wrap("shelf", "", f"<h1>{e(title)}</h1><p class='note'>{e(message)}</p>"), token)

        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0 or length > BOOK_LIMIT + 1024 * 1024:
            fail(400, "没能上传", "单个文件不超过 300MB。")
            return
        try:
            fields, filename, data = split_upload(self.headers.get("Content-Type", ""), self.rfile.read(length))
        except ValueError as err:
            fail(400, "没能上传", str(err))
            return
        if not self.token_ok({"token": [fields.get("token", "")]}, token):
            fail(400, "页面过期", "刷新页面后重新上传。")
            return
        try:
            dest = store_shelf_book(ROOT, filename, data, fields.get("mode", "rename"))
        except (PermissionError, OSError) as err:
            fail(400, "没能上传", str(err))
            return
        if script:
            self.send_json(200, {"ok": True, "name": dest.name})
        else:
            self.redirect(PREFIX + "/shelf")

    def do_POST(self) -> None:
        if (urlparse(self.path).path.rstrip("/") or PREFIX) == PREFIX + "/login":
            self.submit_login()
            return
        if not self.require_user():
            return
        token = self.cabinet_token()
        parsed = urlparse(self.path)
        if parsed.path.rstrip("/") == PREFIX + "/shelf/upload":
            self.receive_book(token)
            return
        if parsed.path.rstrip("/") != PREFIX + "/do":
            self.send_html(404, "找不到", self.wrap("lib", "", "<h1>找不到</h1>"), token)
            return
        form = self.read_form()
        if form is None:
            self.send_html(400, "路径不对", self.wrap("lib", "", "<h1>路径不对</h1>"), token)
            return
        if not self.token_ok(form, token):
            self.send_html(400, "页面过期", self.wrap("lib", "", "<h1>页面过期</h1><p class='note'>返回后重新提交。</p>"), token)
            return
        action = form.get("action", [""])[0]
        lib = form.get("lib", [""])[0]
        try:
            self.dispatch(action, form, lib, token)
        except PermissionError:
            self.send_html(400, "路径不对", self.wrap("lib", lib, "<h1>路径不对</h1>"), token)
        except FileNotFoundError as err:
            self.send_html(404, "找不到", self.wrap("lib", lib, f"<h1>找不到</h1><p class='note'>{e(err)}</p>"), token)
        except OSError:
            self.send_html(500, "没能完成", self.wrap("lib", lib, "<h1>没能完成</h1><p class='note'>文件可能正在被占用。</p>"), token)

    def dispatch(self, action: str, form: dict[str, list[str]], lib: str, token: str) -> None:
        if action == "trash":
            rel = form.get("p", [""])[0]
            assert_note_rel(lib, rel)
            lib_root = library_dir(ROOT, lib)
            src = child_in(lib_root, rel)
            if not src.exists() or src.resolve() == lib_root:
                raise FileNotFoundError("找不到")
            parent = src.relative_to(lib_root).parent.as_posix()
            move_to_trash(lib_root, src)
            self.redirect(browse(lib, "" if parent == "." else parent))
            return
        if action == "restore":
            lib_root = library_dir(ROOT, lib)
            item = trash_item(lib_root, form.get("stamp", [""])[0])
            restore_item(lib_root, item)
            self.redirect(qurl(PREFIX + "/trash", lib=lib))
            return
        if action == "purge":
            lib_root = library_dir(ROOT, lib)
            item = trash_item(lib_root, form.get("stamp", [""])[0])
            parent = item.path.parent
            remove_tree(item.path)
            cleanup_empty(parent, lib_root)
            self.redirect(qurl(PREFIX + "/trash", lib=lib))
            return
        if action == "empty":
            lib_root = library_dir(ROOT, lib)
            trash = lib_root / TRASH
            if trash.exists():
                shutil.rmtree(trash)
            self.redirect(qurl(PREFIX + "/trash", lib=lib))
            return
        if action == "loose":
            remove_tree(loose_target(ROOT, form.get("name", [""])[0]))
            self.redirect(PREFIX + "/loose")
            return
        if action == "shelf-trash":
            shelf_trash_book(ROOT, form.get("name", [""])[0])
            self.redirect(PREFIX + "/shelf")
            return
        if action == "shelf-restore":
            base = shelf_root(ROOT)
            restore_item(base, trash_item(base, form.get("stamp", [""])[0]))
            self.redirect(PREFIX + "/shelf/trash")
            return
        if action == "shelf-purge":
            base = shelf_root(ROOT)
            item = trash_item(base, form.get("stamp", [""])[0])
            parent = item.path.parent
            remove_tree(item.path)
            cleanup_empty(parent, base)
            self.redirect(PREFIX + "/shelf/trash")
            return
        if action == "account-add":
            user = form.get("user", [""])[0]
            password = form.get("password", [""])[0]
            again = form.get("again", [""])[0]
            err = account_add_error(user, password, again, read_users())
            if err:
                body = self.wrap("accounts", "", account_form(self.user, "add", user, err, token))
                self.send_html(200, "添加账号", body, token)
                return
            ok, msg = save_password(user, password)
            if not ok:
                body = self.wrap("accounts", "", account_form(self.user, "add", user, "没能保存账号", token))
                self.send_html(500, "添加账号", body, token)
                return
            self.redirect(PREFIX + "/accounts")
            return
        if action == "account-pass":
            user = form.get("user", [""])[0]
            old = form.get("old", [""])[0]
            password = form.get("password", [""])[0]
            again = form.get("again", [""])[0]
            old_ok = verify_password(user, old) if user == self.user and old else False
            err = account_pass_error(user, self.user, old, password, again, read_users(), old_ok)
            if err:
                body = self.wrap("accounts", "", account_form(self.user, "pass", user, err, token))
                self.send_html(200, "改密码", body, token)
                return
            ok, _msg = save_password(user, password)
            if not ok:
                body = self.wrap("accounts", "", account_form(self.user, "pass", user, "没能保存账号", token))
                self.send_html(500, "改密码", body, token)
                return
            self.redirect(PREFIX + "/accounts")
            return
        if action == "account-drop":
            user = form.get("user", [""])[0]
            err = account_drop_error(user, self.user, read_users())
            if err:
                self.send_html(200, "删除账号", self.wrap("accounts", "", f"<h1>删除账号</h1><p class='err'>{e(err)}</p>"), token)
                return
            ok, _msg = delete_password(user)
            if not ok:
                self.send_html(500, "删除账号", self.wrap("accounts", "", "<h1>没能删除账号</h1>"), token)
                return
            self.redirect(PREFIX + "/accounts")
            return
        raise FileNotFoundError("找不到")


def check_password(user: str, password: str) -> bool:
    if not user or ":" in user or "\n" in user or "\r" in user:
        return False
    return verify_password(user, password)


def main() -> None:
    os.umask(0o022)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()

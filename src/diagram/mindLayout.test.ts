import { describe, expect, it } from "vitest";
import { addSummary, parseMind, type MindDoc } from "./mindmap";
import { foldButtonGeom, layoutMind, linkPath, type MindBox, type MindLayout } from "./mindLayout";
import { textWidth } from "./measure";
import type { MindStructure } from "./spark";

function ok(text: string): MindDoc {
  const r = parseMind(text, "根");
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.doc;
}

const SRC = `mindmap
  根
    A
      A1
      A2
    B
      B1
    C
    D
      D1
      D2
      D3
`;

function byText(doc: MindDoc, l: MindLayout): Record<string, MindBox> {
  const out: Record<string, MindBox> = {};
  const walk = (n: MindDoc["root"]) => {
    const b = l.boxes.get(n.id);
    if (b) out[n.text] = b;
    n.children.forEach(walk);
    n.summaries?.forEach((s) => walk(s.node));
  };
  walk(doc.root);
  return out;
}

function overlaps(l: MindLayout): string[] {
  const bs = [...l.boxes.values()];
  const out: string[] = [];
  for (let i = 0; i < bs.length; i++) {
    for (let j = i + 1; j < bs.length; j++) {
      const a = bs[i];
      const b = bs[j];
      if (a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5) out.push(`${a.id}/${b.id}`);
    }
  }
  return out;
}

const cx = (b: MindBox) => b.x + b.w / 2;
const cy = (b: MindBox) => b.y + b.h / 2;

describe("layoutMind", () => {
  const structures: MindStructure[] = ["right", "left", "balanced", "down", "fishbone"];

  it.each(structures)("%s：节点互不重叠，坐标从 0 开始，每个可见节点都有连线", (structure) => {
    const doc = ok(SRC);
    const l = layoutMind(doc.root, new Set(), { structure });
    expect(overlaps(l)).toEqual([]);
    const bs = [...l.boxes.values()];
    // 鱼骨图的主骨尾巴比最左边的节点还靠左
    if (structure === "fishbone") expect(Math.min(...bs.map((b) => b.x))).toBeGreaterThan(0);
    else expect(Math.min(...bs.map((b) => b.x))).toBeCloseTo(0);
    expect(Math.min(...bs.map((b) => b.y))).toBeCloseTo(0);
    expect(l.links).toHaveLength(bs.length - 1);
    expect(Math.max(...bs.map((b) => b.x + b.w))).toBeLessThanOrEqual(l.width + 0.5);
  });

  it("向右、向左、向下：子节点在父节点的对应一侧", () => {
    const doc = ok(SRC);
    const r = byText(doc, layoutMind(doc.root, new Set(), { structure: "right" }));
    expect(r.A.x).toBeGreaterThan(r["根"].x + r["根"].w);
    expect(r.A1.x).toBeGreaterThan(r.A.x + r.A.w);
    const lft = byText(doc, layoutMind(doc.root, new Set(), { structure: "left" }));
    expect(lft.A.x + lft.A.w).toBeLessThan(lft["根"].x);
    expect(lft.A1.x + lft.A1.w).toBeLessThan(lft.A.x);
    const d = byText(doc, layoutMind(doc.root, new Set(), { structure: "down" }));
    expect(d.A.y).toBeGreaterThan(d["根"].y + d["根"].h);
    expect(d.A.x).toBeLessThan(d.B.x);
    expect(d.A1.y).toBeGreaterThan(d.A.y + d.A.h);
    expect(d.A.sib).toBe("h");
  });

  it("左右平衡：前一半在右，后一半在左", () => {
    const doc = ok(SRC);
    const b = byText(doc, layoutMind(doc.root, new Set(), { structure: "balanced" }));
    const root = b["根"];
    expect(b.A.x).toBeGreaterThan(root.x);
    expect(b.B.x).toBeGreaterThan(root.x);
    expect(b.C.x + b.C.w).toBeLessThan(root.x);
    expect(b.D.x + b.D.w).toBeLessThan(root.x);
    expect(b.C.dir).toBe("left");
    expect(b.D1.x + b.D1.w).toBeLessThan(b.D.x);
  });

  it("鱼骨图：鱼头在最右，大骨上下交替、从右往左排，不显示概要", () => {
    const doc = ok(SRC);
    const [a, bNode] = doc.root.children;
    addSummary(doc, [a.id, bNode.id], "小结");
    const l = layoutMind(doc.root, new Set(), { structure: "fishbone" });
    const b = byText(doc, l);
    const root = b["根"];
    for (const k of ["A", "B", "C", "D", "A1", "D3"]) expect(b[k].x + b[k].w).toBeLessThanOrEqual(root.x + 0.5);
    expect(cy(b.A)).toBeLessThan(cy(root));
    expect(cy(b.B)).toBeGreaterThan(cy(root));
    expect(cy(b.C)).toBeLessThan(cy(root));
    expect(cx(b.A)).toBeGreaterThan(cx(b.C));
    expect(b["小结"]).toBeUndefined();
    expect(l.brackets).toEqual([]);
    expect(l.spine).toBeTruthy();
  });

  it("概要节点在它概括的子树外侧，概要节点较高时前后留出空白", () => {
    const doc = ok(SRC);
    const [a, b, c] = doc.root.children;
    const s = addSummary(doc, [b.id, c.id], "小结")!;
    const sNode = doc.root.summaries![0].node;
    for (let i = 0; i < 6; i++) sNode.children.push({ id: `x${i}`, text: `细节${i}`, children: [], comments: [] });
    const l = layoutMind(doc.root, new Set(), { structure: "right" });
    const t = byText(doc, l);
    expect(overlaps(l)).toEqual([]);
    expect(t["小结"].x).toBeGreaterThan(t.B1.x + t.B1.w);
    expect(t["小结"].summary).toBe(true);
    expect(l.brackets.map((x) => x.id)).toEqual([s]);
    expect(t["细节0"].x).toBeGreaterThan(t["小结"].x + t["小结"].w);
    void a;
    // 标准间距：开口离内容 20，括号肩到尖 12，尖端到概要节点 24
    const far = Math.max(t.B.x + t.B.w, t.B1.x + t.B1.w, t.C.x + t.C.w);
    expect(t["小结"].x - far).toBeCloseTo(56, 0);
    expect(Number(l.brackets[0].d.slice(1).split(" ")[0]) - far).toBeCloseTo(20, 0);
  });

  it("概要空隙跟着主题间距缩放，向左时同样留在外侧", () => {
    const doc = ok(SRC);
    const [, b, c] = doc.root.children;
    addSummary(doc, [b.id, c.id], "小结");
    const gap = (structure: MindStructure, spacing: "compact" | "standard" | "loose") => {
      const t = byText(doc, layoutMind(doc.root, new Set(), { structure, spacing }));
      if (structure === "left") {
        const near = Math.min(t.B.x, t.B1.x, t.C.x);
        return near - (t["小结"].x + t["小结"].w);
      }
      const far = Math.max(t.B.x + t.B.w, t.B1.x + t.B1.w, t.C.x + t.C.w);
      return t["小结"].x - far;
    };
    expect(gap("right", "compact")).toBeCloseTo(34, 0);
    expect(gap("right", "loose")).toBeCloseTo(84, 0);
    expect(gap("left", "standard")).toBeCloseTo(56, 0);
  });

  it("六种线条：同一父节点的子节点折点在同一列", () => {
    const a = { x: 0, y: 0 };
    const b = { x: 100, y: 60 };
    expect(linkPath(a, b, "h", "curve")).toBe("M0 0C50 0 50 60 100 60");
    expect(linkPath(a, b, "h", "elbow")).toBe("M0 0L50 0L50 60L100 60");
    expect(linkPath(a, b, "h", "round")).toContain("Q50 0");
    expect(linkPath(a, b, "h", "fork")).toBe("M0 0L35 0L65 60L100 60");
    expect(linkPath(a, b, "h", "straight")).toBe("M0 0L100 60");
    expect(linkPath(a, b, "h", "slant")).toBe("M0 0L50 60L100 60");
    expect(linkPath(a, { x: 60, y: 100 }, "v", "elbow")).toBe("M0 0L0 50L60 50L60 100");
    const doc = ok(SRC);
    const l = layoutMind(doc.root, new Set(), { line: "elbow" });
    const trunks = l.links.filter((x) => x.from === doc.root.id).map((x) => x.d.split("L")[1].split(" ")[0]);
    expect(new Set(trunks).size).toBe(1);
  });

  it("纯文字外观：不画框也不画下划线，连线接在文字两端的中间；设了背景的节点仍画框", () => {
    const doc = ok(SRC);
    const a = doc.root.children[0];
    const l = layoutMind(doc.root, new Set(), { look: "text", styles: new Map([[a.id, { bg: "mint" }]]) });
    const t = byText(doc, l);
    expect(t["根"].boxed).toBe(false);
    expect(t["根"].underline).toBe(false);
    expect(t.B.boxed).toBe(false);
    expect(t.A1.underline).toBe(false);
    expect(t.A.boxed).toBe(true);
    const link = l.links.find((x) => x.to === t.B1.id)!;
    const end = link.d.split(" ").slice(-2).map(Number);
    expect(end).toEqual([t.B1.x, t.B1.y + t.B1.h / 2]);
    const fish = byText(doc, layoutMind(doc.root, new Set(), { look: "text", structure: "fishbone" }));
    expect(fish.A1.underline).toBe(false);
    expect(fish.A.underline).toBe(false);
  });

  function pathNums(d: string): number[] {
    return [...d.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
  }

  it("向右、向左：连线接在两侧边的垂直中点，高节点也不贴底", () => {
    const doc = ok(`mindmap
  产品思维导图
    破壁思维
      用户采纳机制
        用户切换意愿 = （新产品体验价值 - 存量老办法价值）- 综合切换成本
`);
    const formula = doc.root.children[0].children[0].children[0];
    formula.w = 160;
    const right = layoutMind(doc.root, new Set(), { structure: "right" });
    const box = right.boxes.get(formula.id)!;
    const parent = right.boxes.get(box.parent!)!;
    expect(box.underline).toBe(false);
    expect(box.lines.length).toBeGreaterThan(1);
    expect(box.h).toBeGreaterThanOrEqual(box.lines.length * box.lineH + box.padY * 2 - 0.01);
    const link = right.links.find((x) => x.to === formula.id)!;
    const n = pathNums(link.d);
    const clear = foldButtonGeom(0).clear;
    expect(n[0]).toBeCloseTo(parent.x + parent.w + clear);
    expect(n[1]).toBeCloseTo(parent.y + parent.h / 2);
    expect(n[3]).toBeCloseTo(n[1]);
    expect(n[5]).toBeCloseTo(n[7]);
    expect(n[6]).toBeCloseTo(box.x);
    expect(n[7]).toBeCloseTo(box.y + box.h / 2);
    expect(Math.abs(n[7] - (box.y + box.h))).toBeGreaterThan(box.h * 0.2);

    const left = layoutMind(doc.root, new Set(), { structure: "left" });
    const lb = left.boxes.get(formula.id)!;
    const lp = left.boxes.get(lb.parent!)!;
    const ln = pathNums(left.links.find((x) => x.to === formula.id)!.d);
    expect(ln[0]).toBeCloseTo(lp.x - clear);
    expect(ln[1]).toBeCloseTo(lp.y + lp.h / 2);
    expect(ln[6]).toBeCloseTo(lb.x + lb.w);
    expect(ln[7]).toBeCloseTo(lb.y + lb.h / 2);
  });

  it("向下：连线接在父节点底边中点和子节点顶边中点", () => {
    const doc = ok(SRC);
    const bNode = doc.root.children[1];
    bNode.text = "很长的说明".repeat(12);
    bNode.w = 90;
    const l = layoutMind(doc.root, new Set(), { structure: "down" });
    const t = byText(doc, l);
    const b = l.boxes.get(bNode.id)!;
    const link = l.links.find((x) => x.to === b.id)!;
    const n = pathNums(link.d);
    expect(n[0]).toBeCloseTo(t["根"].x + t["根"].w / 2);
    expect(n[1]).toBeCloseTo(t["根"].y + t["根"].h + foldButtonGeom(0).clear);
    expect(n[n.length - 2]).toBeCloseTo(b.x + b.w / 2);
    expect(n[n.length - 1]).toBeCloseTo(b.y);
    expect(b.h).toBeGreaterThan(t.A.h);
    expect(n[n.length - 1]).toBeLessThan(b.y + b.h / 2);
  });

  it("手动宽度让文字换行，高度跟着长高，连线用新的宽高", () => {
    const doc = ok(`mindmap
  根
    用户切换意愿 = （新产品体验价值 - 存量老办法价值）- 综合切换成本
      补充
`);
    const node = doc.root.children[0];
    node.w = 720;
    const wide = layoutMind(doc.root, new Set()).boxes.get(node.id)!;
    node.w = 96;
    const narrow = layoutMind(doc.root, new Set());
    const b = narrow.boxes.get(node.id)!;
    const child = narrow.boxes.get(node.children[0].id)!;
    expect(b.w).toBeLessThan(wide.w);
    expect(b.lines.length).toBeGreaterThan(wide.lines.length);
    expect(b.h).toBeGreaterThan(wide.h);
    expect(b.h).toBeGreaterThanOrEqual(b.lines.length * b.lineH + b.padY * 2 - 0.01);
    for (const line of b.lines) expect(textWidth(line, b.size, b.weight)).toBeLessThanOrEqual(b.w - b.padX * 2 + 1);
    expect(overlaps(narrow)).toEqual([]);
    const link = narrow.links.find((x) => x.to === child.id)!;
    const n = pathNums(link.d);
    expect(n[0]).toBeCloseTo(b.x + b.w + foldButtonGeom(0).clear);
    expect(n[1]).toBeCloseTo(b.y + b.h / 2);
    expect(n[6]).toBeCloseTo(child.x);
    expect(n[7]).toBeCloseTo(child.y + child.h / 2);
    node.h = 12;
    const floored = layoutMind(doc.root, new Set()).boxes.get(node.id)!;
    expect(floored.h).toBeGreaterThanOrEqual(floored.lines.length * floored.lineH + floored.padY * 2 - 0.01);
    node.h = 360;
    const tall = layoutMind(doc.root, new Set()).boxes.get(node.id)!;
    expect(tall.h).toBeGreaterThanOrEqual(360);
    node.w = 1;
    const tiny = layoutMind(doc.root, new Set()).boxes.get(node.id)!;
    expect(tiny.w).toBeGreaterThanOrEqual(48);
  });

  it("主题间距：紧凑比宽松占地小；字号越大节点越大；折叠后显示隐藏数量", () => {
    const doc = ok(SRC);
    const compact = layoutMind(doc.root, new Set(), { spacing: "compact" });
    const loose = layoutMind(doc.root, new Set(), { spacing: "loose" });
    expect(compact.width).toBeLessThan(loose.width);
    expect(compact.height).toBeLessThan(loose.height);
    const a = doc.root.children[0];
    const big = layoutMind(doc.root, new Set(), { styles: new Map([[a.id, { size: "xl" as const, bold: true }]]) });
    const normal = layoutMind(doc.root, new Set());
    expect(big.boxes.get(a.id)!.h).toBeGreaterThan(normal.boxes.get(a.id)!.h);
    expect(big.boxes.get(a.id)!.size).toBe(Math.round(14 * 1.45));
    const px = layoutMind(doc.root, new Set(), { styles: new Map([[a.id, { size: 24 }]]) });
    expect(px.boxes.get(a.id)!.size).toBe(24);
    expect(px.boxes.get(a.id)!.h).toBeGreaterThan(normal.boxes.get(a.id)!.h);
    expect(px.boxes.get(doc.root.id)!.size).toBe(16);
    expect(big.boxes.get(a.id)!.weight).toBe(700);
    const folded = layoutMind(doc.root, new Set([doc.root.children[3].id]));
    expect(folded.boxes.get(doc.root.children[3].id)!.hidden).toBe(3);
    expect(folded.boxes.get(doc.root.children[3].id)!.foldable).toBe(true);
    expect(folded.boxes.get(doc.root.children[2].id)!.foldable).toBe(false);
    expect(folded.boxes.size).toBe(8);
  });

  it("图片：小图不放大，长边不超过 200，文字更宽时图片居中，手动宽度可以超过 200", () => {
    const doc = ok("mindmap\n  根\n    短\n    一二三四五六七八九十甲乙丙丁戊己庚辛壬癸一二三四五六七八九十甲乙丙丁戊己庚辛\n");
    const root = doc.root;
    root.text = "";
    root.image = "读书笔记.mind.assets/a.png";
    root.iw = 400;
    root.ih = 200;
    const empty = layoutMind(doc.root, new Set()).boxes.get(root.id)!;
    expect(empty.photo).toMatchObject({ x: 18, y: 11, w: 200, h: 100 });
    expect(empty.w).toBe(236);
    expect(empty.h).toBe(122);
    expect(empty.lines).toEqual([]);
    expect(empty.boxed).toBe(true);
    expect(empty.underline).toBe(false);
    expect(root.w).toBeUndefined();

    const small = doc.root.children[0];
    small.image = "读书笔记.mind.assets/b.png";
    small.iw = 40;
    small.ih = 20;
    const sb = layoutMind(doc.root, new Set()).boxes.get(small.id)!;
    expect(sb.photo!.w).toBe(40);
    expect(sb.photo!.h).toBe(20);

    const wide = doc.root.children[1];
    wide.image = "读书笔记.mind.assets/c.png";
    wide.iw = 40;
    wide.ih = 20;
    const wb = layoutMind(doc.root, new Set()).boxes.get(wide.id)!;
    expect(wb.photo!.w).toBe(40);
    expect(wb.w).toBeGreaterThan(40 + wb.padX * 2);
    expect(wb.photo!.x).toBeGreaterThan(wb.padX);
    expect(wb.h).toBeGreaterThanOrEqual(wb.contentH);
    expect(wb.contentH).toBeGreaterThan(wb.photo!.h + wb.padY * 2);

    root.text = "根";
    root.w = 480;
    root.iw = 100;
    root.ih = 50;
    const scaled = layoutMind(doc.root, new Set()).boxes.get(root.id)!;
    expect(scaled.photo!.w).toBe(480 - 18 * 2);
    expect(scaled.photo!.h).toBe(222);
    expect(scaled.photo!.w).toBeGreaterThan(200);
    expect(scaled.w).toBeGreaterThanOrEqual(480);
    expect(scaled.h).toBeGreaterThanOrEqual(scaled.contentH);
    root.h = 20;
    const floored = layoutMind(doc.root, new Set()).boxes.get(root.id)!;
    expect(floored.h).toBe(floored.contentH);
    expect(floored.h).toBeGreaterThan(20);
    root.h = 900;
    const tall = layoutMind(doc.root, new Set()).boxes.get(root.id)!;
    expect(tall.h).toBeGreaterThanOrEqual(900);
    expect(tall.photo!.h).toBe(222);

    const plainDoc = ok("mindmap\n  根\n    A\n      B\n");
    const leaf = plainDoc.root.children[0].children[0];
    const bare = layoutMind(plainDoc.root, new Set(), { look: "text" }).boxes.get(leaf.id)!;
    expect(bare.boxed).toBe(false);
    expect(bare.underline).toBe(false);
    leaf.image = "读书.mind.assets/a.png";
    leaf.iw = 80;
    leaf.ih = 40;
    const withPhoto = layoutMind(plainDoc.root, new Set(), { look: "text" }).boxes.get(leaf.id)!;
    expect(withPhoto.boxed).toBe(true);
    expect(withPhoto.underline).toBe(false);
  });
});

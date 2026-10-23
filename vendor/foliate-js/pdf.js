// Spark：原写法 new URL(`vendor/pdfjs/${path}`, import.meta.url) 会让 Vite 的 glob 插件报错并且这些文件不会被打进包。
// 改成固定的绝对路径，由 vite.config.ts 在手机端构建时把 vendor/pdfjs 拷到 dist-mobile 的同一路径下。
const pdfjsPath = path => new URL(`/vendor/foliate-js/vendor/pdfjs/${path}`, location.href).toString()

import { pagesToPaint, samePaintScale } from '../../src/lib/readerPerf.ts'
import './vendor/pdfjs/pdf.mjs'
const pdfjsLib = globalThis.pdfjsLib
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsPath('pdf.worker.mjs')

const fetchText = async url => await (await fetch(url)).text()

// https://raw.githubusercontent.com/mozilla/pdf.js/refs/tags/v5.5.207/web/text_layer_builder.css
const textLayerBuilderCSS = await fetchText(pdfjsPath('text_layer_builder.css'))

// https://raw.githubusercontent.com/mozilla/pdf.js/refs/tags/v5.5.207/web/annotation_layer_builder.css
const annotationLayerBuilderCSS = await fetchText(pdfjsPath('annotation_layer_builder.css'))

const render = async (page, doc, zoom, track) => {
    const cssScale = Number(zoom)
    if (!doc || !Number.isFinite(cssScale) || cssScale <= 0) return
    // 位图缩放没变就不要再光栅。适合整页时观察器会连着调用，不能每帧都画
    const paintScale = cssScale * devicePixelRatio
    if (samePaintScale(doc.__sparkScale, paintScale) && doc.querySelector('#canvas canvas')) return
    const gen = (doc.__sparkGen = (doc.__sparkGen ?? 0) + 1)
    const prev = doc.__sparkTask
    doc.__sparkTask = null
    if (prev) {
        try { prev.cancel() } catch { /* 换缩放时丢掉还没画完的那一笔 */ }
    }
    const scale = paintScale
    const viewport = page.getViewport({ scale })
    const cssW = viewport.width / devicePixelRatio
    const cssH = viewport.height / devicePixelRatio
    // 位图按像素密度画清晰，排版尺寸用屏幕像素，避免默认比屏幕大、只露出一角
    const meta = doc.querySelector('meta[name="viewport"]')
    if (meta) meta.setAttribute('content', `width=${cssW}, height=${cssH}, initial-scale=1, maximum-scale=1`)
    doc.documentElement.style.transform = 'none'
    doc.documentElement.style.width = `${cssW}px`
    doc.documentElement.style.height = `${cssH}px`
    doc.documentElement.style.overflow = 'hidden'
    doc.documentElement.style.touchAction = 'none'
    doc.body.style.margin = '0'
    doc.body.style.touchAction = 'none'
    doc.body.style.width = `${cssW}px`
    doc.body.style.height = `${cssH}px`
    doc.body.style.overflow = 'hidden'
    doc.documentElement.style.setProperty('--scale-factor', String(zoom))

    // the canvas must be in the `PDFDocument`'s `ownerDocument`
    // (`globalThis.document` by default); that's where the fonts are loaded
    const canvas = document.createElement('canvas')
    canvas.height = viewport.height
    canvas.width = viewport.width
    canvas.style.width = `${cssW}px`
    canvas.style.height = `${cssH}px`
    const canvasContext = canvas.getContext('2d')
    const task = page.render({ canvasContext, viewport })
    doc.__sparkTask = task
    if (typeof track === 'function') track(task)
    try {
        await task.promise
    } catch (e) {
        if (doc.__sparkGen !== gen || e?.name === 'RenderingCancelledException') return
        throw e
    }
    if (doc.__sparkGen !== gen) return
    doc.querySelector('#canvas').replaceChildren(doc.adoptNode(canvas))
    await paintLayers(page, doc, viewport)
    if (doc.__sparkGen !== gen) return
    doc.__sparkScale = paintScale
    if (!('NativePages' in globalThis)) doc.dispatchEvent(new CustomEvent('spark-text-layer'))
}

const paintLayers = async (page, doc, viewport) => {
    const container = doc.querySelector('.textLayer')
    // 手机上文字层会在放大拖动时叠出一层重影。阅读页不靠它选字。
    if ('NativePages' in globalThis) {
        container.replaceChildren()
        container.style.display = 'none'
    } else {
    const textLayer = new pdfjsLib.TextLayer({
        textContentSource: await page.streamTextContent(),
        container, viewport,
    })
    await textLayer.render()

    // hide "offscreen" canvases appended to docuemnt when rendering text layer
    // https://github.com/mozilla/pdf.js/blob/642b9a5ae67ef642b9a8808fd9efd447e8c350e2/web/pdf_viewer.css#L51-L58
    for (const canvas of document.querySelectorAll('.hiddenCanvasElement'))
        Object.assign(canvas.style, {
            position: 'absolute',
            top: '0',
            left: '0',
            width: '0',
            height: '0',
            display: 'none',
        })

    // fix text selection
    // https://github.com/mozilla/pdf.js/blob/642b9a5ae67ef642b9a8808fd9efd447e8c350e2/web/text_layer_builder.js#L105-L107
    const endOfContent = document.createElement('div')
    endOfContent.className = 'endOfContent'
    container.append(endOfContent)
    // TODO: this only works in Firefox; see https://github.com/mozilla/pdf.js/pull/17923
    container.onpointerdown = () => container.classList.add('selecting')
    container.onpointerup = () => container.classList.remove('selecting')
    }

    const div = doc.querySelector('.annotationLayer')
    if ('NativePages' in globalThis) {
        div.replaceChildren()
        div.style.display = 'none'
    } else {
    const linkService = {
        goToDestination: () => {},
        getDestinationHash: dest => JSON.stringify(dest),
        addLinkAttributes: (link, url) => link.href = url,
    }
    await new pdfjsLib.AnnotationLayer({ page, viewport, div, linkService })
        .render({ annotations: await page.getAnnotations() })
    }
}

const renderPage = async (page, getImageBlob) => {
    const viewport = page.getViewport({ scale: 1 })
    if (getImageBlob) {
        const canvas = document.createElement('canvas')
        canvas.height = viewport.height
        canvas.width = viewport.width
        const canvasContext = canvas.getContext('2d')
        await page.render({ canvasContext, viewport }).promise
        return new Promise(resolve => canvas.toBlob(resolve))
    }
    const src = URL.createObjectURL(new Blob([`
        <!DOCTYPE html>
        <html lang="en">
        <meta charset="utf-8">
        <meta name="viewport" content="width=${viewport.width}, height=${viewport.height}">
        <style>
        html, body {
            margin: 0;
            padding: 0;
        }
        /*
        https://github.com/mozilla/pdf.js/commit/bd05b255fabfc313b194bfe9a17ccded4d90fb5a
        */
        :root {
          --user-unit: 1;
          --total-scale-factor: calc(var(--scale-factor) * var(--user-unit));
          --scale-round-x: 1px;
          --scale-round-y: 1px;
        }
        ${textLayerBuilderCSS}
        ${annotationLayerBuilderCSS}
        </style>
        <div id="canvas"></div>
        <div class="textLayer"></div>
        <div class="annotationLayer"></div>
    `], { type: 'text/html' }))
    const onZoom = ({ doc, scale }) => render(page, doc, scale)
    return { src, onZoom }
}

const makeTOCItem = item => ({
    label: item.title,
    href: JSON.stringify(item.dest),
    subitems: item.items.length ? item.items.map(makeTOCItem) : null,
})

export const makePDF = async file => {
    const transport = new pdfjsLib.PDFDataRangeTransport(file.size, [])
    transport.requestDataRange = (begin, end) => {
        file.slice(begin, end).arrayBuffer().then(chunk => {
            transport.onDataRange(begin, chunk)
        })
    }
    const pdf = await pdfjsLib.getDocument({
        range: transport,
        cMapUrl: pdfjsPath('cmaps/'),
        standardFontDataUrl: pdfjsPath('standard_fonts/'),
        isEvalSupported: false,
    }).promise

    const book = { rendition: { layout: 'pre-paginated' } }

    const { metadata, info } = await pdf.getMetadata() ?? {}
    // TODO: for better results, parse `metadata.getRaw()`
    book.metadata = {
        title: metadata?.get('dc:title') ?? info?.Title,
        author: metadata?.get('dc:creator') ?? info?.Author,
        contributor: metadata?.get('dc:contributor'),
        description: metadata?.get('dc:description') ?? info?.Subject,
        language: metadata?.get('dc:language'),
        publisher: metadata?.get('dc:publisher'),
        subject: metadata?.get('dc:subject'),
        identifier: metadata?.get('dc:identifier'),
        source: metadata?.get('dc:source'),
        rights: metadata?.get('dc:rights'),
    }

    const outline = await pdf.getOutline()
    book.toc = outline?.map(makeTOCItem)

    const shells = new Map()
    const rasters = new Map()
    const tasks = new Map()
    let shown = 0
    let dead = false
    const drop = (index) => {
        const task = tasks.get(index)
        tasks.delete(index)
        if (task) {
            try { task.cancel() } catch { /* 离开窗口就停掉还在画的那一页 */ }
        }
        const shell = shells.get(index)
        if (shell) URL.revokeObjectURL(shell)
        shells.delete(index)
        const raster = rasters.get(index)
        if (raster) URL.revokeObjectURL(raster.url)
        rasters.delete(index)
    }
    const touch = (index) => {
        shown = index
        const keep = new Set(pagesToPaint(index, pdf.numPages))
        for (const key of [...shells.keys()]) if (!keep.has(key)) drop(key)
        for (const key of [...rasters.keys()]) if (!keep.has(key)) drop(key)
    }
    const remember = async (index, doc, paintScale) => {
        if (dead || !pagesToPaint(shown, pdf.numPages).includes(index)) return
        const canvas = doc.querySelector('#canvas canvas')
        if (!canvas) return
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
        if (!blob || dead || !pagesToPaint(shown, pdf.numPages).includes(index)) return
        const url = URL.createObjectURL(blob)
        const prev = rasters.get(index)
        if (prev) URL.revokeObjectURL(prev.url)
        rasters.set(index, {
            paintScale,
            url,
            cssW: parseFloat(doc.documentElement.style.width),
            cssH: parseFloat(doc.documentElement.style.height),
            pxW: canvas.width,
            pxH: canvas.height,
        })
    }
    const showCached = async (doc, zoom, hit) => {
        const { cssW, cssH } = hit
        const meta = doc.querySelector('meta[name="viewport"]')
        if (meta) meta.setAttribute('content', `width=${cssW}, height=${cssH}, initial-scale=1, maximum-scale=1`)
        doc.documentElement.style.transform = 'none'
        doc.documentElement.style.width = `${cssW}px`
        doc.documentElement.style.height = `${cssH}px`
        doc.documentElement.style.overflow = 'hidden'
        doc.documentElement.style.touchAction = 'none'
        doc.body.style.margin = '0'
        doc.body.style.touchAction = 'none'
        doc.body.style.width = `${cssW}px`
        doc.body.style.height = `${cssH}px`
        doc.body.style.overflow = 'hidden'
        doc.documentElement.style.setProperty('--scale-factor', String(zoom))
        const canvas = document.createElement('canvas')
        canvas.width = hit.pxW
        canvas.height = hit.pxH
        canvas.style.width = `${cssW}px`
        canvas.style.height = `${cssH}px`
        const image = new Image()
        image.src = hit.url
        await image.decode()
        canvas.getContext('2d').drawImage(image, 0, 0)
        doc.querySelector('#canvas').replaceChildren(doc.adoptNode(canvas))
    }
    const paintPage = async (index, doc, scale) => {
        touch(index)
        const cssScale = Number(scale)
        if (!doc || !Number.isFinite(cssScale) || cssScale <= 0) return
        const paintScale = cssScale * devicePixelRatio
        const hit = rasters.get(index)
        const page = await pdf.getPage(index + 1)
        if (hit && samePaintScale(hit.paintScale, paintScale)) {
            try {
                await showCached(doc, cssScale, hit)
                const viewport = page.getViewport({ scale: paintScale })
                await paintLayers(page, doc, viewport)
                doc.__sparkScale = paintScale
                if (!('NativePages' in globalThis)) doc.dispatchEvent(new CustomEvent('spark-text-layer'))
                return
            } catch (e) {
                console.warn(e)
                URL.revokeObjectURL(hit.url)
                rasters.delete(index)
            }
        }
        await render(page, doc, cssScale, task => {
            const prev = tasks.get(index)
            if (prev && prev !== task) {
                try { prev.cancel() } catch { /* 新的一笔替换还没画完的 */ }
            }
            tasks.set(index, task)
        })
        if (tasks.get(index)) tasks.delete(index)
        if (!samePaintScale(doc.__sparkScale, paintScale)) return
        await remember(index, doc, paintScale)
    }
    book.sections = Array.from({ length: pdf.numPages }).map((_, i) => ({
        id: i,
        load: async () => {
            touch(i)
            let src = shells.get(i)
            if (!src) {
                const page = await pdf.getPage(i + 1)
                const viewport = page.getViewport({ scale: 1 })
                src = URL.createObjectURL(new Blob([`
        <!DOCTYPE html>
        <html lang="en">
        <meta charset="utf-8">
        <meta name="viewport" content="width=${viewport.width}, height=${viewport.height}">
        <style>
        html, body { margin: 0; padding: 0; }
        :root {
          --user-unit: 1;
          --total-scale-factor: calc(var(--scale-factor) * var(--user-unit));
          --scale-round-x: 1px;
          --scale-round-y: 1px;
        }
        ${textLayerBuilderCSS}
        ${annotationLayerBuilderCSS}
        </style>
        <div id="canvas"></div>
        <div class="textLayer"></div>
        <div class="annotationLayer"></div>
    `], { type: 'text/html' }))
                shells.set(i, src)
            }
            return { src, onZoom: ({ doc, scale }) => paintPage(i, doc, scale) }
        },
        size: 1000,
        // 电脑端查找要靠这一页的文字。手机有 NativePages，不改它原来的空结果。
        // 没有文字层的扫描页返回空文档，这一页就没有命中。
        ...(!('NativePages' in globalThis) ? { createDocument: async () => {
            const doc = document.implementation.createHTMLDocument('')
            try {
                const page = await pdf.getPage(i + 1)
                const content = await page.getTextContent()
                const lines = []
                let line = ''
                for (const item of content.items) {
                    if (typeof item.str === 'string') line += item.str
                    if (item.hasEOL) {
                        lines.push(line)
                        line = ''
                    }
                }
                if (line) lines.push(line)
                const pre = doc.createElement('pre')
                pre.textContent = lines.join('\n')
                doc.body.append(pre)
            } catch (e) {
                console.warn(e)
            }
            return doc
        } } : {}),
    }))
    book.isExternal = uri => /^\w+:/i.test(uri)
    book.resolveHref = async href => {
        const parsed = JSON.parse(href)
        const dest = typeof parsed === 'string'
            ? await pdf.getDestination(parsed) : parsed
        const index = await pdf.getPageIndex(dest[0])
        return { index }
    }
    book.splitTOCHref = async href => {
        const parsed = JSON.parse(href)
        const dest = typeof parsed === 'string'
            ? await pdf.getDestination(parsed) : parsed
        const index = await pdf.getPageIndex(dest[0])
        return [index, null]
    }
    book.getTOCFragment = doc => doc.documentElement
    book.getCover = async () => renderPage(await pdf.getPage(1), true)
    book.destroy = () => {
        if (dead) return
        dead = true
        for (const key of new Set([...shells.keys(), ...rasters.keys(), ...tasks.keys()])) drop(key)
        pdf.destroy()
    }
    return book
}

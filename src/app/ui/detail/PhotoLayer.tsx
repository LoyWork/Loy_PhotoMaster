import classNames from 'classnames'
import React from 'react'
import { findDOMNode } from 'react-dom'

import { profileDetailView } from 'app/LogConstants'
import BackgroundClient from 'app/BackgroundClient'
import { ColorGrading, DevelopSettings } from 'app/CommonTypes'
import PhotoCanvas from 'app/renderer/PhotoCanvas'
import { Texture } from 'app/renderer/WebGLCanvas'
import { CameraMetrics } from 'app/util/CameraMetrics'
import { HistogramData } from 'app/util/DevelopUtil'
import { Size } from 'app/util/GeometryTypes'
import { bindMany, isShallowEqual } from 'app/util/LangUtil'
import { isNeutral } from 'app/util/ColorGradingUtil'

import { DetailMode } from './DetailTypes'
import TextureCache, { TextureError } from './TextureCache'

import './PhotoLayer.less'


export type PhotoLayerLoadingState = 'loading' | 'done' | TextureError


export interface Props {
    className?: any
    style?: any
    mode: DetailMode
    /** The size of the detail body (in px) */
    bodySize: Size
    imagePath: string
    imagePathPrev: string | null
    imagePathNext: string | null
    cameraMetrics: CameraMetrics | null
    colorGrading: ColorGrading | null
    /** The develop settings to render (white balance, light, colour, vignette…) */
    develop: DevelopSettings | null
    onLoadingStateChange(loadingState: PhotoLayerLoadingState): void
    onTextureChange(textureSize: Size): void
    /** Reports the histogram of the rendered photo (null while no photo is rendered) */
    onHistogramChange(histogram: HistogramData | null): void
}

export default class PhotoLayer extends React.Component<Props> {

    private canvas: PhotoCanvas | null = null
    private textureCache: TextureCache | null = null

    private canvasImagePath: string | null = null
    private previewTexture: Texture | null = null
    private previewPath: string | null = null
    private previewSettings: DevelopSettings | null = null
    private previewFailed = false
    private previewRunning = false
    private deferredHideCanvasTimeout: ReturnType<typeof setTimeout> | null = null

    private prevLoadingState: PhotoLayerLoadingState | null = null


    constructor(props: Props) {
        super(props)
        bindMany(this, 'onTextureFetched')
    }

    componentDidMount() {
        // Let the shared photo surface show around the image; exports keep their opaque default.
        this.canvas = new PhotoCanvas([0, 0, 0, 0])
        const canvasElem = this.canvas.getElement()
        canvasElem.className = 'PhotoLayer-canvas'
        canvasElem.style.display = 'none'
        const mainElem = findDOMNode(this.refs.main) as HTMLDivElement
        mainElem.appendChild(canvasElem)

        this.textureCache = new TextureCache({
            canvas: this.canvas,
            maxCacheSize: 5,
            profile: profileDetailView,
            onTextureFetched: this.onTextureFetched
        })

        this.updateCanvas({})
    }

    componentWillUnmount() {
        this.previewTexture?.destroy()
        if (this.deferredHideCanvasTimeout) clearTimeout(this.deferredHideCanvasTimeout)
        if (this.canvas) {
            const canvasElem = this.canvas.getElement()
            canvasElem.parentNode!.removeChild(canvasElem)
            this.canvas = null
        }
    }

    private requestDevelopPreview(path: string, settings: DevelopSettings) {
        if (this.previewRunning || this.previewSettings === settings) return
        this.previewRunning = true
        this.previewSettings = settings
        this.previewFailed = false
        void BackgroundClient.renderDevelop(path, settings, true).then(image => {
            if (!this.canvas || this.previewPath !== path || this.previewSettings !== settings) return
            const next = this.canvas.createTextureFromRgb(image)
            this.previewTexture?.destroy()
            this.previewTexture = next
            this.canvasImagePath = null
        }).catch(error => {
            if (this.props.imagePath === path && this.props.develop === settings) {
                this.previewFailed = true
                console.error(error)
            }
        }).finally(() => {
            this.previewRunning = false
            this.updateCanvas(this.props)
        })
    }

    componentDidUpdate(prevProps: Props) {
        this.updateCanvas(prevProps)
    }

    private setLoadingState(loadingState: PhotoLayerLoadingState) {
        if (loadingState !== this.prevLoadingState) {
            this.prevLoadingState = loadingState
            this.props.onLoadingStateChange(loadingState)
        }
    }

    private onTextureFetched(imagePath: string, texture: Texture | null) {
        if (imagePath === this.props.imagePath && texture) {
            this.props.onTextureChange({ width: texture.width, height: texture.height })
        }
        this.updateCanvas(this.props)
    }

    private updateCanvas(prevProps: Partial<Props>) {
        const { props, canvas, textureCache } = this
        if (!canvas || !textureCache) {
            return
        }

        textureCache.setImagesToFetch([ props.imagePath, props.imagePathNext, props.imagePathPrev ])

        const native = props.develop?.process !== undefined
        const previewPath = native ? props.imagePath : null
        if (this.previewPath !== previewPath) {
            this.previewPath = previewPath
            this.previewTexture?.destroy()
            this.previewTexture = null
            this.previewSettings = null
            this.previewFailed = false
            this.canvasImagePath = null
        }
        if (native) {
            this.requestDevelopPreview(props.imagePath, props.develop!)
            if (this.previewFailed) {
                canvas.getElement().style.display = 'none'
                this.canvasImagePath = null
                this.setLoadingState('error-loading')
                return
            }
        }

        const textureError = textureCache.getTextureError(props.imagePath)
        if (textureError) {
            canvas.getElement().style.display = 'none'
            this.setLoadingState(textureError)
            return
        }

        let canvasChanged = false

        if (this.canvasImagePath !== props.imagePath) {
            const original = textureCache.getTexture(props.imagePath)
            const texture = this.previewTexture || original
            canvas.setBaseTexture(texture, false)
            this.canvasImagePath = texture ? props.imagePath : null
            if (original) {
                this.props.onTextureChange({ width: original.width, height: original.height })
            }
            canvasChanged = true
        }

        if (props.bodySize !== prevProps.bodySize) {
            const canvasElem = canvas.getElement()
            canvasElem.style.width  = `${props.bodySize.width}px`
            canvasElem.style.height = `${props.bodySize.height}px`
        }

        if (props.mode !== prevProps.mode || props.cameraMetrics !== prevProps.cameraMetrics) {
            canvas.setClipRect((props.mode === 'view' && props.cameraMetrics) ? props.cameraMetrics.cropRect : null)
            canvasChanged = true
        }

        if (props.cameraMetrics !== prevProps.cameraMetrics) {
            if (props.cameraMetrics) {
                canvas
                    .setSize(props.cameraMetrics.canvasSize)
                    .setProjectionMatrix(props.cameraMetrics.projectionMatrix)
                    .setCameraMatrix(props.cameraMetrics.cameraMatrix)
            }
            canvasChanged = true
        }

        if (props.colorGrading !== prevProps.colorGrading || native !== (prevProps.develop?.process !== undefined)) {
            canvas.setColorGrading(native || isNeutral(props.colorGrading) ? null : props.colorGrading)
            canvasChanged = true
        }

        if (props.develop !== prevProps.develop) {
            canvas.setDevelop(native ? null : props.develop)
            canvasChanged = true
        }

        if (canvasChanged) {
            if (props.cameraMetrics && canvas.isValid()) {
                if (this.deferredHideCanvasTimeout) {
                    clearTimeout(this.deferredHideCanvasTimeout)
                    this.deferredHideCanvasTimeout = null
                }
                canvas.update()
                canvas.getElement().style.display = 'block'
                this.setLoadingState('done')
                this.props.onHistogramChange(canvas.getHistogram())
            } else if (!this.deferredHideCanvasTimeout) {
                // We hide the old image of an invalid canvas with a little delay,
                // in order to avoid blinking if loading the next texture and photo work is fast
                this.deferredHideCanvasTimeout = setTimeout(() => {
                    this.deferredHideCanvasTimeout = null
                    canvas.getElement().style.display = 'none'
                    this.setLoadingState('loading')
                }, 100)
            }
        }
    }

    render() {
        const { props } = this
        return (
            <div
                ref="main"
                className={classNames(props.className, 'PhotoLayer')}
                style={{ ...props.style, width: props.bodySize.width, height: props.bodySize.height }}
            />
        )
    }
}

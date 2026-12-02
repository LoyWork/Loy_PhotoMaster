import { Photo, PhotoWork, PhotoRenderOptions, PhotoRenderFormat, BinaryString } from 'app/CommonTypes'
import { updatePhoto } from 'app/controller/PhotoController'
import { CameraMetricsBuilder } from 'app/util/CameraMetrics'
import { decodeImageDataUrlAsBinaryString, getMasterPath } from 'app/util/DataUtil'
import { Size } from 'app/util/GeometryTypes'
import { isShallowEqual } from 'app/util/LangUtil'
import SerialJobQueue from 'app/util/SerialJobQueue'
import Profiler from 'app/util/Profiler'

import PhotoCanvas from './PhotoCanvas'
import BackgroundClient from 'app/BackgroundClient'


type RenderJobSource =
    {
        type: 'photo'
        photo: Photo
        photoWork: PhotoWork
    } |
    {
        type: 'image'
        imagePath: string
    }

interface RenderJob {
    source: RenderJobSource
    maxSize: Size | null
    options: PhotoRenderOptions
    profiler: Profiler | null
}

const queue = new SerialJobQueue(
    (newJob, existingJob) =>
        (
            newJob.source.type === 'photo' && existingJob.source.type === 'photo' &&
            newJob.source.photo.id === existingJob.source.photo.id &&
            isShallowEqual(newJob.maxSize, existingJob.maxSize) &&
            isShallowEqual(newJob.options, existingJob.options)
        ) ? newJob : null,
    renderNext)


let cameraMetricsBuilder = new CameraMetricsBuilder()
let canvas: PhotoCanvas | null = null

const mimeTypeByFormat: { [K in PhotoRenderFormat]: string } = {
    jpg:  'image/jpeg',
    webp: 'image/webp',
    png:  'image/png',
}


export async function renderPhoto(photo: Photo, photoWork: PhotoWork, maxSize: Size | null, options: PhotoRenderOptions,
    profiler: Profiler | null = null): Promise<BinaryString>
{
    return queue.addJob({ source: { type: 'photo', photo, photoWork }, maxSize, options, profiler })
}


export async function renderImage(imagePath: string, maxSize: Size | null, options: PhotoRenderOptions,
    profiler: Profiler | null = null): Promise<BinaryString>
{
    return queue.addJob({ source: { type: 'image', imagePath }, maxSize, options, profiler })
}


async function renderNext(job: RenderJob): Promise<BinaryString> {
    const { source, options, profiler } = job
    if (profiler) profiler.addPoint('Waited in queue')

    if (canvas === null) {
        canvas = new PhotoCanvas()
        if (profiler) profiler.addPoint('Created canvas')
    }

    let imagePath: string
    if (source.type === 'photo') {
        imagePath = getMasterPath(source.photo)
    } else if (source.type === 'image') {
        imagePath = source.imagePath
    } else {
        throw new Error(`Unsupported source type: ${source['type']}`)
    }
    const develop = source.type === 'photo' ? source.photoWork.develop : undefined
    const proxy = develop?.process !== undefined && !!options.thumbnail && source.type === 'photo' &&
        source.photo.masterWidth > 0 && source.photo.masterHeight > 0
    const texture = develop?.process !== undefined
        ? canvas.createTextureFromRgb(await BackgroundClient.renderDevelop(imagePath, develop, proxy))
        : await canvas.createTextureFromFile(imagePath, profiler)
    const textureSize = proxy && source.type === 'photo'
        ? { width: source.photo.masterWidth, height: source.photo.masterHeight }
        : { width: texture.width, height: texture.height }

    // Get camera metrics
    const cameraMetrics = cameraMetricsBuilder
        .setCanvasSize(job.maxSize)
        .setAdjustCanvasSize(job.maxSize !== null)
        .setTextureSize(textureSize)
        .setPhotoWork(source.type === 'photo' ? source.photoWork : {})
        .getCameraMetrics()

    // Update photo size in DB (asynchronously)
    if (source.type === 'photo') {
        const { photo } = source
        const { cropRect } = cameraMetrics
        const { width: masterWidth, height: masterHeight } = textureSize
        const masterSizeIsWrong = photo.masterWidth !== masterWidth || photo.masterHeight !== masterHeight
        const editedSizeIsWrong = photo.editedWidth !== cropRect.width || photo.editedHeight !== cropRect.height
        if (masterSizeIsWrong || photo.editedWidth !== cropRect.width || photo.editedHeight !== cropRect.height) {
            if (masterSizeIsWrong) {
                console.info(`Correcting master size of #${photo.id} (${getMasterPath(photo)}) from ${photo.masterWidth}x${photo.masterHeight} to ${masterWidth}x${masterHeight}`)
            }
            if (editedSizeIsWrong) {
                console.info(`Correcting edited size of #${photo.id} (${getMasterPath(photo)}) from ${photo.editedWidth}x${photo.editedHeight} to ${cropRect.width}x${cropRect.height}`)
            }
            updatePhoto(photo, { masterWidth, masterHeight, editedWidth: cropRect.width, editedHeight: cropRect.height })
        }
        if (profiler) profiler.addPoint('Checked photo size in DB')
    }

    // Render thumbnail
    canvas
        .setBaseTexture(texture)
        .setSize(cameraMetrics.canvasSize)
        .setProjectionMatrix(cameraMetrics.projectionMatrix)
        .setCameraMatrix(cameraMetrics.cameraMatrix)
        .setDevelop(develop?.process === undefined ? develop || null : null)
        .setColorGrading(source.type === 'photo' && develop?.process === undefined ? source.photoWork.colorGrading || null : null)
        .update()
    if (profiler) profiler.addPoint('Rendered canvas')

    let dataUrl: string
    try {
        if (!canvas.isValid()) throw new Error('Photo rendering canvas not valid')
        dataUrl = canvas.getElement().toDataURL(mimeTypeByFormat[options.format], options.quality)
    } finally {
        canvas.setBaseTexture(null)
    }
    if (profiler) profiler.addPoint('Encoded thumbnail to data URL')
    const dataBinaryString = decodeImageDataUrlAsBinaryString(dataUrl)
    if (profiler) profiler.addPoint('Convert data URL into binary string')
    return dataBinaryString
}

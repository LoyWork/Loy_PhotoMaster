import { invoke, InvokeArgs } from '@tauri-apps/api/core'

import {
    DecodedHeifImage,
    DevelopSettings,
    DeletePhotosResult,
    DuplicatePhotoGroup,
    SimilarScanResult,
    SimilarSensitivity,
    SimilarScanMode,
    SimilarModelStatus,
    EmptyTrashResult,
    ExifData,
    MetaData,
    Photo,
    PhotoDetail,
    PhotoExportOptions,
    PhotoFilter,
    PhotoFolder,
    PhotoId,
    PhotoSection,
    PhotoSectionId,
    PhotoSet,
    PhotoWork,
    Settings,
    Tag,
    Licenses,
    UiConfig,
} from 'app/CommonTypes'


// Command names are converted from camelCase to snake_case because Tauri expects Rust-style command names.
const toSnakeCase = (s: string): string =>
    s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)

async function invokeCommand<T>(action: string, payload?: InvokeArgs): Promise<T> {
    let result: T
    try {
        result = await invoke(toSnakeCase(action), payload ?? {})
    } catch (error) {
        throw new Error(`Invoking ${action} on background failed: ${error}`)
    }
    return result
}

const BackgroundClient = {
    onBeforeRenderUi(payload: { locale: string, localeTexts: Record<string, string> }): Promise<void> {
        return invokeCommand('onBeforeRenderUi', payload)
    },

    toggleFullScreen(): Promise<void> {
        return invokeCommand('toggleFullScreen')
    },

    toggleDevTools(): Promise<void> {
        return invokeCommand('toggleDevTools')
    },

    toggleUiTester(): Promise<void> {
        return invokeCommand('toggleUiTester')
    },

    setExportMenuEnabled(enabled: boolean): Promise<void> {
        return invokeCommand('setExportMenuEnabled', { enabled })
    },

    reloadUi(): Promise<void> {
        return invokeCommand('reloadUi')
    },

    fetchUiConfig(): Promise<UiConfig> {
        return invokeCommand('fetchUiConfig')
    },

    fetchSettings(): Promise<Settings> {
        return invokeCommand('fetchSettings')
    },

    storeSettings(settings: Settings): Promise<void> {
        return invokeCommand('storeSettings', { settings })
    },

    fetchLicenses(): Promise<Licenses> {
        return invokeCommand('fetchLicenses')
    },

    fileExists(path: string): Promise<boolean> {
        return invokeCommand('fileExists', { path })
    },

    getFileSize(path: string): Promise<number> {
        return invokeCommand('getFileSize', { path })
    },

    showItemInFolder(fullPath: string): Promise<void> {
        return invokeCommand('showItemInFolder', { fullPath })
    },

    openPhotoDirectory(directory: string): Promise<void> {
        return invokeCommand('openPhotoDirectory', { directory })
    },

    readMetadataOfImage(imagePath: string): Promise<MetaData> {
        return invokeCommand('readMetadataOfImage', { imagePath })
    },

    async getExifData(path: string): Promise<ExifData | null> {
        const data = await invokeCommand<ExifData | null>('getExifData', { path })
        if (data) {
            // Rust `Vec<u8>` arrives as a plain JSON number array; the info panel branches on
            // `instanceof Uint8Array` for these raw byte blobs, so restore the typed-array shape.
            if (data.makerNote) {
                data.makerNote = new Uint8Array(data.makerNote as unknown as number[])
            }
            if (data.userComment) {
                data.userComment = new Uint8Array(data.userComment as unknown as number[])
            }
        }
        return data
    },

    async loadHeifFile(path: string): Promise<DecodedHeifImage> {
        // The command returns raw bytes (an 8-byte little-endian header with width/height, then the
        // interleaved RGB8 pixels) as an ArrayBuffer, avoiding a > 100 MB JSON number array.
        const buf = await invokeCommand<ArrayBuffer>('loadHeifFile', { path })
        const header = new DataView(buf)
        const width = header.getUint32(0, true)
        const height = header.getUint32(4, true)
        const data = new Uint8Array(buf, 8) // view over the pixel bytes, no copy
        return { width, height, data }
    },

    extractRawPreviewJpg(path: string): Promise<ArrayBuffer> {
        return invokeCommand<ArrayBuffer>('extractRawPreviewJpg', { path })
    },

    async loadRawFile(path: string): Promise<DecodedHeifImage> {
        const buf = await invokeCommand<ArrayBuffer>('loadRawFile', { path })
        const header = new DataView(buf)
        const width = header.getUint32(0, true)
        const height = header.getUint32(4, true)
        if (!width || !height || buf.byteLength !== 8 + width * height * 3) {
            throw new Error('Invalid RAW image response')
        }
        return { width, height, data: new Uint8Array(buf, 8) }
    },

    async renderDevelop(path: string, settings: DevelopSettings, preview: boolean): Promise<DecodedHeifImage> {
        const buf = await invokeCommand<ArrayBuffer>('renderDevelop', { path, settings, preview })
        const header = new DataView(buf)
        const width = header.getUint32(0, true)
        const height = header.getUint32(4, true)
        if (!width || !height || buf.byteLength !== 8 + width * height * 3) {
            throw new Error('Invalid develop image response')
        }
        return { width, height, data: new Uint8Array(buf, 8) }
    },

    autoDevelop(path: string, settings: DevelopSettings, whiteBalance: boolean): Promise<DevelopSettings> {
        return invokeCommand('autoDevelop', { path, settings, whiteBalance })
    },

    selectScanDirectories(): Promise<string[] | undefined> {
        return invokeCommand('selectScanDirectories')
    },

    selectExportDirectory(): Promise<string | undefined> {
        return invokeCommand('selectExportDirectory')
    },

    selectWallpaperFile(): Promise<string | undefined> {
        return invokeCommand('selectWallpaperFile')
    },

    wallpaperFileExists(path: string): Promise<boolean> {
        return invokeCommand('wallpaperFileExists', { path })
    },

    startImport(): Promise<void> {
        return invokeCommand('startImport')
    },

    toggleImportPaused(): Promise<void> {
        return invokeCommand('toggleImportPaused')
    },

    cancelImport(): Promise<void> {
        return invokeCommand('cancelImport')
    },

    fetchTotalPhotoCount(): Promise<number> {
        return invokeCommand('fetchTotalPhotoCount')
    },

    scanDuplicatePhotos(): Promise<DuplicatePhotoGroup[]> {
        return invokeCommand('scanDuplicatePhotos')
    },

    scanSimilarPhotos(scanId: string, sensitivity: SimilarSensitivity, mode: SimilarScanMode = 'quick'): Promise<SimilarScanResult> {
        return invokeCommand('scanSimilarPhotos', { scanId, sensitivity, mode })
    },

    fetchSimilarModelStatus(): Promise<SimilarModelStatus> {
        return invokeCommand('fetchSimilarModelStatus')
    },

    cancelSimilarScan(scanId: string): Promise<void> {
        return invokeCommand('cancelSimilarScan', { scanId })
    },

    fetchPhotoFolders(): Promise<PhotoFolder[]> {
        return invokeCommand('fetchPhotoFolders')
    },

    fetchSections(filter: PhotoFilter, sectionIdsToKeepLoaded?: PhotoSectionId[]): Promise<PhotoSection[]> {
        return invokeCommand('fetchSections', { filter, sectionIdsToKeepLoaded })
    },

    fetchSectionPhotos(sectionIds: PhotoSectionId[], filter: PhotoFilter): Promise<PhotoSet[]> {
        return invokeCommand('fetchSectionPhotos', { sectionIds, filter })
    },

    updatePhotos(photoIds: PhotoId[], update: Partial<Photo>): Promise<void> {
        return invokeCommand('updatePhotos', { photoIds, update })
    },

    deletePhotos(photoIds: PhotoId[]): Promise<DeletePhotosResult> {
        return invokeCommand('deletePhotos', { photoIds })
    },

    deletePhotosFromDisk(photoIds: PhotoId[]): Promise<DeletePhotosResult> {
        return invokeCommand('deletePhotosFromDisk', { photoIds })
    },

    emptyTrash(): Promise<EmptyTrashResult> {
        return invokeCommand('emptyTrash')
    },

    fetchPhotoDetail(photoId: PhotoId): Promise<PhotoDetail> {
        return invokeCommand('fetchPhotoDetail', { photoId })
    },

    fetchPhotoWorkOfPhoto(photo: Photo): Promise<PhotoWork> {
        return invokeCommand('fetchPhotoWorkOfPhoto', { photo })
    },

    storePhotoWork(photoDir: string, photoFilename: string, photoWork: PhotoWork): Promise<void> {
        return invokeCommand('storePhotoWork', { photoDir, photoFilename, photoWork })
    },

    createThumbnail(photo: Photo): Promise<void> {
        return invokeCommand('createThumbnail', { photo })
    },

    deleteThumbnail(photoId: PhotoId): Promise<void> {
        return invokeCommand('deleteThumbnail', { photoId })
    },

    fetchTags(): Promise<Tag[]> {
        return invokeCommand('fetchTags')
    },

    storePhotoTags(photoId: PhotoId, photoTags: string[]): Promise<Tag[] | null> {
        return invokeCommand('storePhotoTags', { photoId, photoTags })
    },

    exportPhoto(photo: Photo, photoIndex: number, options: PhotoExportOptions): Promise<void> {
        return invokeCommand('exportPhoto', { photo, photoIndex, options })
    },
}

export default BackgroundClient

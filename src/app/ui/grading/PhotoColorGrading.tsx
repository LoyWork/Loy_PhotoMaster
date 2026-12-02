import classNames from 'classnames'
import React from 'react'
import { Button, Icon, IconName, NonIdealState } from '@blueprintjs/core'

import { ColorGrading, ColorGradingWheel as Wheel, DevelopSettings, MixerBand, MIXER_BANDS, MIXER_BAND_COLORS, Photo } from 'app/CommonTypes'
import BackgroundClient from 'app/BackgroundClient'
import { msg } from 'app/i18n/i18n'
import { clampWheel, neutralGrading, withDefaults } from 'app/util/ColorGradingUtil'
import { CONTROLS, DEVELOP_PROCESS, DEVELOP_VERSION, SectionId, findControl, isDevelopNeutral } from 'app/util/DevelopUtil'
import { getMasterPath } from 'app/util/DataUtil'
import { bindMany } from 'app/util/LangUtil'
import Toolbar from 'app/ui/widget/Toolbar'

import ColorGradingWheel from './ColorGradingWheel'
import DevelopSlider from './DevelopSlider'
import ToneCurveEditor from './ToneCurveEditor'
import PointColorEditor from './PointColorEditor'
import Histogram from './Histogram'
import { HistogramData } from 'app/util/DevelopUtil'

import './PhotoColorGrading.less'


/** Debounce time before a finished edit is saved to the PhotoWork sidecar */
const saveDebounceMs = 300

type WheelMode = 'shadows' | 'midtones' | 'highlights' | 'global'

type GradingMode = '3way' | 'shadows' | 'midtones' | 'highlights' | 'global'

const gradingModes: GradingMode[] = [ '3way', 'shadows', 'midtones', 'highlights', 'global' ]

const tonalModes: ('shadows' | 'midtones' | 'highlights')[] = [ 'shadows', 'midtones', 'highlights' ]

/** The mode row's icon tabs (like LightCraft's grading tabs) */
const modeIcons: { [mode in GradingMode]: IconName } = {
    '3way': 'style',
    shadows: 'moon',
    midtones: 'circle',
    highlights: 'flash',
    global: 'globe-network',
}

/** The develop panel's sections, in panel order (like LightCraft's `section()` calls) */
const SECTIONS: { id: SectionId, title: string, icon: IconName }[] = [
    { id: 'light', title: 'Light', icon: 'contrast' },
    { id: 'curve', title: 'Tone Curve', icon: 'timeline-line-chart' },
    { id: 'color', title: 'Color', icon: 'tint' },
    { id: 'mixer', title: 'Color Mixer', icon: 'filter' },
    { id: 'pointColor', title: 'Point Color', icon: 'tint' },
    { id: 'grading', title: 'Color Grading', icon: 'style' },
    { id: 'effects', title: 'Effects', icon: 'clean' },
    { id: 'detail', title: 'Detail', icon: 'locate' },
    { id: 'calibration', title: 'Calibration', icon: 'settings' },
]

/** The mixer's flyout groups: each band opens its own hue/sat/lum sliders */
const WB_MODES: { id: string, label: string, temp: number, tint: number }[] = [
    { id: 'asShot', label: 'As Shot', temp: 6500, tint: 0 },
    { id: 'auto', label: 'Auto', temp: 5500, tint: 5 },
    { id: 'daylight', label: 'Daylight', temp: 5500, tint: 10 },
    { id: 'cloudy', label: 'Cloudy', temp: 6500, tint: 10 },
    { id: 'shade', label: 'Shade', temp: 7500, tint: 10 },
    { id: 'tungsten', label: 'Tungsten', temp: 2850, tint: 0 },
    { id: 'fluorescent', label: 'Fluorescent', temp: 3800, tint: 21 },
    { id: 'flash', label: 'Flash', temp: 5500, tint: 0 },
]

const PROFILES = [
    ['lc.color', 'Color'], ['lc.neutral', 'Neutral'], ['lc.vivid', 'Vivid'],
    ['lc.landscape', 'Landscape'], ['lc.portrait', 'Portrait'], ['lc.mono', 'Monochrome'],
]

export interface Props {
    style?: any
    className?: any
    isActive: boolean
    photo?: Photo
    /** The develop settings as stored in the photo's PhotoWork (lags behind while dragging) */
    develop: DevelopSettings | null
    /** The color grading (legacy field, may exist without `develop`) */
    colorGrading: ColorGrading | null
    /** The live histogram of the rendered photo */
    histogram?: HistogramData | null
    closeGrading: () => void
    onSave?: () => Promise<boolean>
    /**
     * Called for every change (also during drags): the parent shows it live and saves it
     * (debounced on its side for wheel gestures — sliders only commit on release).
     */
    onDevelopChange(develop: DevelopSettings | null): void
    onHiddenWheelsChange?(hidden: readonly WheelMode[]): void
    /** Legacy grading-only callback (kept for the panel's grading mode, see `colorGrading`) */
    onColorGradingChange(colorGrading: ColorGrading | null): void
}

interface State {
    saveState: 'idle' | 'saving' | 'saved' | 'error'
    mode: GradingMode
    /** Which sections are open (LightCraft's `section_open`) */
    openSections: { [id in SectionId]?: boolean }
    /** Sections switched off with the header eye (their effect is skipped in the render) */
    /** Wheels whose effect is temporarily hidden on the photo (for viewing the difference) */
    hiddenWheels: Record<WheelMode, boolean>
    /** The active colour-mixer band */
    mixerBand: MixerBand
    /** The white balance mode dropdown */
    wbMenuOpen: boolean
}

function emptyDevelop(): DevelopSettings {
    return {}
}

/**
 * The develop panel (like the info panel, a right sidebar for the current photo), following
 * LightCraft's edit panel: an RGB histogram, an Edit header (Auto / B&W / Reset), and the Light,
 * Color, Color Mixer, Color Grading, Effects, Detail and Calibration sections as collapsible
 * groups of Lightroom-style sliders.
 */
export default class PhotoColorGrading extends React.Component<Props, State> {

    constructor(props: Props) {
        super(props)
        bindMany(this, 'onClose', 'onReset', 'onAuto', 'onBw', 'toggleSection', 'toggleSectionEnabled',
            'onWbModeSelect', 'onWbMenuToggle')
        this.state = {
            saveState: 'idle',
            mode: '3way',
            openSections: { light: true, color: true },
            hiddenWheels: { shadows: false, midtones: false, highlights: false, global: false },
            mixerBand: 'red',
            wbMenuOpen: false,
        }
    }

    componentDidUpdate(prevProps: Props) {
        if (prevProps.photo?.id !== this.props.photo?.id || (prevProps.isActive && !this.props.isActive)) {
            this.setState({ saveState: 'idle', hiddenWheels: { shadows: false, midtones: false, highlights: false, global: false } })
        } else if (this.state.saveState === 'saved' &&
            (prevProps.develop !== this.props.develop || prevProps.colorGrading !== this.props.colorGrading)) {
            this.setState({ saveState: 'idle' })
        }
    }

    private async onSave() {
        const photoId = this.props.photo?.id
        this.setState({ saveState: 'saving' })
        try {
            const saved = await this.props.onSave?.()
            if (photoId === this.props.photo?.id) this.setState({ saveState: saved ? 'saved' : 'error' })
        } catch {
            if (photoId === this.props.photo?.id) this.setState({ saveState: 'error' })
        }
    }

    // --- the develop state being edited -------------------------------------------------------

    /** The develop settings as they are now (the stored ones, or empty) */
    private get develop(): DevelopSettings {
        const develop = this.props.develop || emptyDevelop()
        return develop.process !== undefined ? develop : { ...develop, grading: this.props.colorGrading || develop.grading }
    }

    private get grading(): ColorGrading {
        return this.develop.grading || neutralGrading()
    }

    /** Reads a control value by id from the develop state (defaults from the spec) */
    private controlValue(id: string): number {
        const spec = findControl(id)
        if (!spec) {
            return 0
        }
        const d = this.develop
        const parts = id.split('.')
        let obj: any = d
        for (const p of parts.slice(0, -1)) {
            obj = obj?.[p]
        }
        const v = obj?.[parts[parts.length - 1]]
        return v === undefined ? spec.default : v
    }

    /** Writes a control value by id into the develop state and reports the change */
    private setControlValue(id: string, value: number, committed: boolean) {
        const spec = findControl(id)
        if (!spec) {
            return
        }
        const develop: DevelopSettings = { ...this.develop }
        const parts = id.split('.')
        let obj: any = develop
        for (const p of parts.slice(0, -1)) {
            obj[p] = { ...(obj[p] || {}) }
            obj = obj[p]
        }
        obj[parts[parts.length - 1]] = value
        if (id === 'wb.temp' || id === 'wb.tint') {
            develop.wb = { ...develop.wb, mode: 'custom' }
        }
        // wb.temp has no neutral value (6500 K *is* neutral) — drop the wb object at 6500/0
        if (id === 'wb.temp' && value === spec.default) {
            if ((develop.wb?.tint ?? 0) === 0) {
                delete develop.wb
            }
        }
        if (id === 'wb.tint' && value === spec.default) {
            if ((develop.wb?.temp ?? 6500) === 6500) {
                delete develop.wb
            }
        }
        this.reportDevelop(develop, committed)
    }

    /**
     * Reports a develop change: the grading lives both in the legacy `colorGrading` prop (which
     * the render path already wires) and in `develop.grading`.
     */
    private reportDevelop(develop: DevelopSettings, committed: boolean) {
        const wb = develop.wb && { mode: 'custom', ...develop.wb }
        this.props.onDevelopChange({ version: DEVELOP_VERSION, process: DEVELOP_PROCESS, ...develop, wb })
        void committed
    }

    // --- header actions ------------------------------------------------------------------------

    private onClose() {
        this.props.closeGrading()
    }

    private onReset() {
        this.props.onColorGradingChange(null)
        this.props.onDevelopChange(null)
        this.props.onHiddenWheelsChange?.([])
        this.setState({ hiddenWheels: { shadows: false, midtones: false, highlights: false, global: false } })
    }

    private onAuto() {
        void this.applyAuto(false)
    }

    private async applyAuto(whiteBalance: boolean) {
        const { photo, develop, colorGrading } = this.props
        if (!photo) return
        try {
            const settings = this.develop
            const adjustment = await BackgroundClient.autoDevelop(getMasterPath(photo), {
                version: DEVELOP_VERSION, process: DEVELOP_PROCESS, ...settings,
                wb: settings.wb && { mode: 'custom', ...settings.wb },
            }, whiteBalance)
            if (this.props.photo?.id === photo.id && this.props.develop === develop && this.props.colorGrading === colorGrading) {
                this.reportDevelop({ ...settings, ...adjustment }, true)
            }
        } catch (error) {
            if (this.props.photo?.id === photo.id) this.setState({ saveState: 'error' })
            console.error(error)
        }
    }

    private onBw() {
        const treatment = this.develop.treatment === 'bw' ? undefined : 'bw'
        const develop: DevelopSettings = { ...this.develop, treatment }
        if (treatment === undefined) {
            delete develop.treatment
        }
        this.reportDevelop(develop, true)
    }

    private toggleSection(id: SectionId) {
        this.setState(state => ({ openSections: { ...state.openSections, [id]: !state.openSections[id] } }))
    }

    private toggleSectionEnabled(id: SectionId) {
        const develop = this.develop
        const sections = develop.disabled_sections ?? []
        const disabled_sections = sections.includes(id) ? sections.filter(section => section !== id) : [...sections, id]
        this.reportDevelop({ ...develop, disabled_sections }, true)
    }

    // --- white balance ---------------------------------------------------------------------------

    private onWbMenuToggle() {
        this.setState(state => ({ wbMenuOpen: !state.wbMenuOpen }))
    }

    private onWbModeSelect(mode: typeof WB_MODES[number]) {
        this.setState({ wbMenuOpen: false })
        if (mode.id === 'auto') {
            void this.applyAuto(true)
            return
        }
        const develop: DevelopSettings = { ...this.develop }
        if (mode.temp === 6500 && mode.tint === 0) {
            delete develop.wb
        } else {
            // LightCraft places daylight (5500 K) at 6500 on the relative white balance scale.
            develop.wb = { mode: mode.id, temp: mode.temp * 6500 / 5500, tint: mode.tint }
        }
        this.reportDevelop(develop, true)
    }

    // --- render -----------------------------------------------------------------------------------

    render() {
        const { props } = this

        let body: JSX.Element | null
        if (!props.isActive) {
            body = null
        } else if (!props.photo) {
            body = (
                <NonIdealState
                    icon="insert"
                    title={msg('PhotoInfo_noSelection_title')}
                    description={msg('PhotoInfo_noSelection_message')}
                />
            )
        } else {
            body = this.renderDevelop()
        }

        return (
            <div className={classNames(props.className, 'PhotoColorGrading bp3-dark')} style={props.style}>
                <Toolbar className="PhotoColorGrading-topBar" isTopBar>
                    <span className="PhotoColorGrading-title">{msg('PhotoColorGrading_title')}</span>
                    <Toolbar.Spacer isTopBar/>
                    <Button icon="cross" minimal={true} onClick={this.onClose} />
                </Toolbar>
                <div className='PhotoColorGrading-body'>
                    {body}
                </div>
                {props.isActive && props.photo && props.onSave &&
                    <div className='PhotoColorGrading-footer'>
                        <span role='status'>{msg(this.state.saveState === 'error' ? 'PhotoColorGrading_saveFailed' : 'PhotoColorGrading_saveHint')}</span>
                        <Button icon={this.state.saveState === 'saved' ? 'tick' : 'floppy-disk'} intent='primary'
                            loading={this.state.saveState === 'saving'} onClick={() => this.onSave()}>
                            {msg(this.state.saveState === 'saved' ? 'PhotoColorGrading_saved' : 'PhotoColorGrading_save')}
                        </Button>
                    </div>
                }
            </div>
        )
    }

    /** The whole develop panel: histogram, Edit header, then every section in panel order */
    private renderDevelop(): JSX.Element {
        const isBw = this.develop.treatment === 'bw'
        return (
            <div className='PhotoColorGrading-content'>
                <Histogram className='PhotoColorGrading-histogram' photo={this.props.photo} histogram={this.props.histogram} />

                <div className='PhotoColorGrading-editHeader'>
                    <span className='PhotoColorGrading-editTitle'>Edit</span>
                    <div className='PhotoColorGrading-editButtons'>
                        <button type='button' className='PhotoColorGrading-textButton' onClick={this.onAuto}>Auto</button>
                        <button
                            type='button'
                            className={classNames('PhotoColorGrading-textButton', { isActive: isBw })}
                            onClick={this.onBw}
                        >
                            B&W
                        </button>
                        <button
                            type='button'
                            className='PhotoColorGrading-textButton'
                            onClick={this.onReset}
                            disabled={!this.hasEdits()}
                        >
                            {msg('PhotoColorGrading_reset')}
                        </button>
                    </div>
                </div>

                {SECTIONS.map(section => this.renderSection(section.id, section.title, section.icon))}
            </div>
        )
    }

    private hasEdits(): boolean {
        const d = this.develop
        return !isDevelopNeutral(d)
    }

    /** A collapsible section with a header (chevron, title, eye), like LightCraft's `section()` */
    private renderSection(id: SectionId, title: string, icon: IconName): JSX.Element {
        const open = !!this.state.openSections[id]
        const disabled = this.develop.disabled_sections?.includes(id)
        return (
            <div key={id} className={classNames('PhotoColorGrading-section', { isDisabled: disabled })}>
                <div className='PhotoColorGrading-sectionHeader' onClick={() => this.toggleSection(id)}>
                    <Icon icon={open ? 'chevron-down' : 'chevron-right'} iconSize={12} className='PhotoColorGrading-sectionChevron' />
                    <Icon icon={icon} iconSize={13} />
                    <span className='PhotoColorGrading-sectionTitle'>{title}</span>
                    <button
                        type='button'
                        className='PhotoColorGrading-eye'
                        title={disabled ? 'Enable this section' : 'Disable this section'}
                        onClick={e => {
                            e.stopPropagation()
                            this.toggleSectionEnabled(id)
                        }}
                    >
                        <Icon icon={disabled ? 'eye-off' : 'eye-open'} iconSize={12} />
                    </button>
                </div>
                {open && !disabled &&
                    <div className='PhotoColorGrading-sectionBody'>
                        {this.renderSectionBody(id)}
                    </div>
                }
            </div>
        )
    }

    private renderSectionBody(id: SectionId): JSX.Element | null {
        switch (id) {
            case 'light': return this.renderLight()
            case 'curve': return this.renderCurve()
            case 'color': return this.renderColor()
            case 'mixer': return this.renderMixer()
            case 'pointColor': return <PointColorEditor key={this.props.photo?.id} colors={this.develop.point_colors ?? []}
                onChange={point_colors => this.reportDevelop({ ...this.develop, point_colors }, true)} />
            case 'grading': return this.renderGradingSection()
            case 'effects': return this.renderEffects()
            case 'detail': return this.renderDetail()
            case 'calibration': return this.renderCalibration()
        }
    }

    private slider(id: string): JSX.Element {
        const spec = findControl(id)
        if (!spec) {
            return null as any
        }
        const value = this.controlValue(id)
        const isNeutralValue = value === spec.default
        return (
            <DevelopSlider
                key={id}
                control={spec}
                value={value}
                // The dependency sliders (vignette.midpoint etc.) enable when their head value moves
                enabled={!isDependentNeutral(id, this.develop)}
                onChange={v => this.setControlValue(id, v, false)}
                onChangeCommitted={v => this.setControlValue(id, v, true)}
            />
        )
        function isDependentNeutral(controlId: string, develop: DevelopSettings): boolean {
            if (controlId.startsWith('vignette.') && controlId !== 'vignette.amount') {
                return (develop.vignette?.amount ?? 0) === 0
            }
            if (controlId.startsWith('grain.') && controlId !== 'grain.amount') {
                return (develop.grain?.amount ?? 0) === 0
            }
            if (controlId.startsWith('detail.sharpen') && controlId !== 'detail.sharpen_amount') {
                return (develop.detail?.sharpen_amount ?? 0) === 0
            }
            return false
        }
    }

    /** The Light section: exposure, contrast, highlights, shadows, whites, blacks */
    private renderLight(): JSX.Element {
        return (
            <>
                {this.slider('light.exposure')}
                {this.slider('light.contrast')}
                {this.slider('light.highlights')}
                {this.slider('light.shadows')}
                {this.slider('light.whites')}
                {this.slider('light.blacks')}
            </>
        )
    }

    private renderCurve(): JSX.Element {
        const develop = this.develop
        return <>
            <ToneCurveEditor key={this.props.photo?.id} curve={develop.curve ?? {}}
                onChange={curve => this.reportDevelop({ ...this.develop, curve }, true)} />
            {CONTROLS.filter(control => control.section === 'curve').map(control => this.slider(control.id))}
        </>
    }

    /** The Color section: the white balance row (mode dropdown + temp/tint), then vibrance/saturation */
    private renderColor(): JSX.Element {
        const develop = this.develop
        const wb = develop.wb
        const profile = develop.profile?.id ?? 'lc.color'
        const currentMode = !wb ? WB_MODES[0] : WB_MODES.find(m => wb.mode ? m.id === wb.mode : m.temp === wb.temp && m.tint === wb.tint)
        return (
            <>
                <label className='PhotoColorGrading-wbRow'>
                    <span>Profile</span>
                    <select value={profile} onChange={e => {
                        const id = e.currentTarget.value
                        this.reportDevelop({ ...develop, profile: id === 'lc.color' ? undefined : { id, amount: 100 } }, true)
                    }}>
                        {PROFILES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                        {!PROFILES.some(([id]) => id === profile) && <option value={profile}>{profile}</option>}
                    </select>
                </label>
                {profile !== 'lc.color' && this.slider('profile.amount')}
                <div className='PhotoColorGrading-wbRow'>
                    <span className='PhotoColorGrading-wbLabel'>White Balance</span>
                    <div className='PhotoColorGrading-wbDropdown'>
                        <button type='button' className='PhotoColorGrading-textButton' onClick={this.onWbMenuToggle}>
                            {currentMode ? currentMode.label : 'Custom'} <Icon icon='chevron-down' iconSize={10} />
                        </button>
                        {this.state.wbMenuOpen &&
                            <div className='PhotoColorGrading-wbMenu'>
                                {WB_MODES.map(m =>
                                    <button
                                        key={m.id}
                                        type='button'
                                        className={classNames('PhotoColorGrading-wbMenuItem', { isActive: currentMode === m })}
                                        onClick={() => this.onWbModeSelect(m)}
                                    >
                                        {m.label}
                                    </button>
                                )}
                            </div>
                        }
                    </div>
                </div>
                {this.slider('wb.temp')}
                {this.slider('wb.tint')}
                {this.slider('color.vibrance')}
                {this.slider('color.saturation')}
            </>
        )
    }

    /** The Color Mixer: one colour dot per band, the active band's hue/sat/lum sliders */
    private renderMixer(): JSX.Element {
        const band = this.state.mixerBand
        const isBw = this.develop.treatment === 'bw'
        return (
            <>
                <div className='PhotoColorGrading-bandRow'>
                    {MIXER_BANDS.map((b, i) =>
                        <button
                            key={b}
                            type='button'
                            className={classNames('PhotoColorGrading-bandDot', { isActive: b === band })}
                            style={{ background: MIXER_BAND_COLORS[i] }}
                            title={b}
                            onClick={() => this.setState({ mixerBand: b })}
                        />
                    )}
                </div>
                {isBw
                    ? this.slider(`bw_mix.${band}`)
                    : <>
                        {this.slider(`mixer.${band}.hue`)}
                        {this.slider(`mixer.${band}.sat`)}
                        {this.slider(`mixer.${band}.lum`)}
                    </>
                }
            </>
        )
    }

    private updateWheel(mode: WheelMode, hue: number, sat: number) {
        const grading: ColorGrading = { ...this.grading }
        const lum = withDefaults(grading[mode]).lum
        grading[mode] = clampWheel({ hue, sat, lum })
        this.reportDevelop({ ...this.develop, grading }, true)
    }

    private updateWheelLum(mode: WheelMode, lum: number) {
        const grading: ColorGrading = { ...this.grading }
        const wheel = withDefaults(grading[mode])
        grading[mode] = clampWheel({ ...wheel, lum })
        this.reportDevelop({ ...this.develop, grading }, true)
    }

    private updateWheelHue(mode: WheelMode, hue: number) {
        const grading: ColorGrading = { ...this.grading }
        const wheel = withDefaults(grading[mode])
        grading[mode] = clampWheel({ ...wheel, hue })
        this.reportDevelop({ ...this.develop, grading }, true)
    }

    private setHidden(mode: WheelMode, hidden: boolean) {
        this.setState(state => ({ hiddenWheels: { ...state.hiddenWheels, [mode]: hidden } }), () => {
            this.props.onHiddenWheelsChange?.(Object.keys(this.state.hiddenWheels)
                .filter(key => this.state.hiddenWheels[key as WheelMode]) as WheelMode[])
        })
    }

    /** The Color Grading section: the mode tabs, the wheels, blending/balance */
    private renderGradingSection(): JSX.Element {
        const grading = this.grading
        return (
            <>
                <div className='PhotoColorGrading-modeRow'>
                    {gradingModes.map(mode =>
                        <Button
                            key={mode}
                            className={classNames('PhotoColorGrading-modeButton', { isActive: this.state.mode === mode })}
                            minimal={true}
                            title={msg(`PhotoColorGrading_mode_${mode}`)}
                            active={this.state.mode === mode}
                            onClick={() => this.setState({ mode })}
                        >
                            <Icon icon={modeIcons[mode]} iconSize={15} />
                        </Button>
                    )}
                </div>

                {this.state.mode === '3way'
                    ? this.render3Way(grading)
                    : this.renderSingle(grading, this.state.mode)
                }

                {this.state.mode === '3way' &&
                    <>
                        {this.slider('grading.blending')}
                        {this.slider('grading.balance')}
                    </>
                }
            </>
        )
    }

    /** The 3-way layout (like LightCraft): three equal wheels, midtones on top, shadows and highlights below */
    private render3Way(grading: ColorGrading): JSX.Element {
        return (
            <div className='PhotoColorGrading-wheels3way'>
                <div className='PhotoColorGrading-wheelSlotRow isMidtones'>
                    <div className='PhotoColorGrading-wheelSlot'>
                        {this.renderWheel('midtones', grading.midtones, 92)}
                    </div>
                </div>
                <div className='PhotoColorGrading-wheelSlotRow'>
                    <div className='PhotoColorGrading-wheelSlot'>
                        {this.renderWheel('shadows', grading.shadows, 92)}
                    </div>
                    <div className='PhotoColorGrading-wheelSlot'>
                        {this.renderWheel('highlights', grading.highlights, 92)}
                    </div>
                </div>
                {tonalModes.map(mode =>
                    <React.Fragment key={mode}>
                        {this.slider(`grading.${mode}.lum`)}
                    </React.Fragment>
                )}
            </div>
        )
    }

    /** One big wheel for a single tonal range, with hue/sat/lum sliders (like LightCraft's tabs) */
    private renderSingle(grading: ColorGrading, mode: WheelMode): JSX.Element {
        const wheel = withDefaults(grading[mode])
        return (
            <div className='PhotoColorGrading-single'>
                <div className='PhotoColorGrading-wheelSlotRow isLarge'>
                    <div className='PhotoColorGrading-wheelSlot'>
                        {this.renderWheel(mode, grading[mode], 140)}
                    </div>
                </div>
                {this.slider(`grading.${mode}.hue`)}
                {this.slider(`grading.${mode}.sat`)}
                {this.slider(`grading.${mode}.lum`)}
            </div>
        )
    }

    private renderWheel(mode: WheelMode, wheel: Wheel | undefined, size: number): JSX.Element {
        const w = withDefaults(wheel)
        return (
            <div className='PhotoColorGrading-wheel'>
                <ColorGradingWheel
                    id={`grading-wheel-${mode}`}
                    size={size}
                    hue={w.hue}
                    sat={w.sat}
                    hidden={this.state.hiddenWheels[mode]}
                    onChangeHueSat={(hue, sat) => this.updateWheel(mode, hue, sat)}
                    onChangeHidden={hidden => this.setHidden(mode, hidden)}
                />
                <div className='PhotoColorGrading-wheelLabel'>{msg(`PhotoColorGrading_mode_${mode}`)}</div>
            </div>
        )
    }

    /** The Effects section: texture/clarity/dehaze, then the Vignette and Grain groups */
    private renderEffects(): JSX.Element {
        return (
            <>
                {this.slider('effects.texture')}
                {this.slider('effects.clarity')}
                {this.slider('effects.dehaze')}
                <div className='PhotoColorGrading-subTitle'>Vignette</div>
                <label className='PhotoColorGrading-wbRow'>
                    <span>Style</span>
                    <select value={this.develop.vignette?.style ?? 'highlightPriority'} onChange={e => {
                        const style = e.currentTarget.value as NonNullable<DevelopSettings['vignette']>['style']
                        const develop = this.develop
                        this.reportDevelop({ ...develop, vignette: { ...develop.vignette, style } }, true)
                    }}>
                        <option value='highlightPriority'>Highlight Priority</option>
                        <option value='colorPriority'>Color Priority</option>
                        <option value='paintOverlay'>Paint Overlay</option>
                    </select>
                </label>
                {this.slider('vignette.amount')}
                {this.slider('vignette.midpoint')}
                {this.slider('vignette.roundness')}
                {this.slider('vignette.feather')}
                {this.slider('vignette.highlights')}
                <div className='PhotoColorGrading-subTitle'>Grain</div>
                {this.slider('grain.amount')}
                {this.slider('grain.size')}
                {this.slider('grain.roughness')}
            </>
        )
    }

    /** The Detail section: sharpening and noise reduction */
    private renderDetail(): JSX.Element {
        return (
            <>
                {this.slider('detail.sharpen_amount')}
                {this.slider('detail.sharpen_radius')}
                {this.slider('detail.sharpen_detail')}
                {this.slider('detail.sharpen_masking')}
                <div className='PhotoColorGrading-subTitle'>Noise Reduction</div>
                {this.slider('detail.nr_luminance')}
                {this.slider('detail.nr_detail')}
                {this.slider('detail.nr_contrast')}
                {this.slider('detail.nr_color')}
                {this.slider('detail.nr_color_detail')}
                {this.slider('detail.nr_color_smoothness')}
            </>
        )
    }

    /** The Calibration section: shadows tint and the primary hue/saturation controls */
    private renderCalibration(): JSX.Element {
        return (
            <>
                {this.slider('calibration.shadows_tint')}
                {this.slider('calibration.red_hue')}
                {this.slider('calibration.red_sat')}
                {this.slider('calibration.green_hue')}
                {this.slider('calibration.green_sat')}
                {this.slider('calibration.blue_hue')}
                {this.slider('calibration.blue_sat')}
            </>
        )
    }

}

export { isDevelopNeutral } from 'app/util/DevelopUtil'

import React, { useState } from 'react'

import { DevelopPointColor } from 'app/CommonTypes'
import { linearSrgbToOklab, oklabToLinearSrgb } from 'app/util/ColorGradingUtil'
import { clamp, hexToRgb } from 'app/util/DevelopUtil'
import DevelopSlider from './DevelopSlider'

const controls = [
    { id: 'hue_shift', label: 'Hue Shift', min: -100, default: 0 },
    { id: 'sat_shift', label: 'Saturation Shift', min: -100, default: 0 },
    { id: 'lum_shift', label: 'Luminance Shift', min: -100, default: 0 },
    { id: 'variance', label: 'Variance', min: -100, default: 0 },
    { id: 'range', label: 'Range', min: 0, default: 50 },
    { id: 'hue_range', label: 'Hue Range', min: 0, default: 50 },
    { id: 'sat_range', label: 'Saturation Range', min: 0, default: 50 },
    { id: 'lum_range', label: 'Luminance Range', min: 0, default: 50 },
] as const

function readColor(hex: string): DevelopPointColor {
    const [r, g, b] = hexToRgb(hex)
    const linear = (byte: number) => {
        const v = byte / 255
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    }
    const [lum, a, bLab] = linearSrgbToOklab([linear(r), linear(g), linear(b)])
    return { lum, chroma: Math.hypot(a, bLab), hue: (Math.atan2(bLab, a) * 180 / Math.PI + 360) % 360 }
}

function displayColor({ lum, chroma, hue }: DevelopPointColor): string {
    const angle = hue * Math.PI / 180
    const rgb = oklabToLinearSrgb([lum, chroma * Math.cos(angle), chroma * Math.sin(angle)])
    return '#' + rgb.map(linear => {
        const encoded = linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055
        return Math.round(255 * clamp(encoded, 0, 1)).toString(16).padStart(2, '0')
    }).join('')
}

export default function PointColorEditor({ colors, onChange }: {
    colors: DevelopPointColor[]
    onChange(colors: DevelopPointColor[]): void
}) {
    const [selection, setSelection] = useState(0)
    const index = Math.min(selection, colors.length - 1)
    const point = colors[index]
    const update = (adjustment: Partial<DevelopPointColor>) =>
        onChange(colors.map((color, at) => at === index ? { ...color, ...adjustment } : color))

    return <>
        <div className='PhotoColorGrading-curveActions'>
            {colors.map((color, at) => <button key={at} type='button' aria-label={`Point color ${at + 1}`}
                className='PhotoColorGrading-textButton' aria-pressed={at === index} onClick={() => setSelection(at)}>
                <span className='PhotoColorGrading-pointSwatch' style={{ background: displayColor(color) }} />
            </button>)}
            <button type='button' className='PhotoColorGrading-textButton' disabled={colors.length >= 8}
                onClick={() => { setSelection(colors.length); onChange([...colors, readColor('#ad7657')]) }}>Add</button>
        </div>
        {point && <>
            <label className='PhotoColorGrading-wbRow'>
                <span>Sample Color</span>
                <input type='color' value={displayColor(point)} onChange={e => update(readColor(e.currentTarget.value))} />
            </label>
            {controls.map(control => <DevelopSlider key={control.id}
                control={{ ...control, section: 'pointColor', max: 100, decimals: 0, step: 1, track: { kind: 'plain' } }}
                value={point[control.id] ?? control.default} onChange={value => update({ [control.id]: value })} />)}
            <button type='button' className='PhotoColorGrading-textButton'
                onClick={() => onChange(colors.filter((_, at) => at !== index))}>Remove sample</button>
        </>}
    </>
}

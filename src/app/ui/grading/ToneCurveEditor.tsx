import React, { useEffect, useRef, useState } from 'react'

import { CurvePoint, DevelopCurve } from 'app/CommonTypes'
import { clamp } from 'app/util/DevelopUtil'

type Channel = 'master' | 'red' | 'green' | 'blue'
const channels: { id: Channel, label: string, color: string }[] = [
    { id: 'master', label: 'RGB', color: '#e5ebf1' },
    { id: 'red', label: 'R', color: '#f67c83' },
    { id: 'green', label: 'G', color: '#86d990' },
    { id: 'blue', label: 'B', color: '#83b2fa' },
]
const identity = [{ x: 0, y: 0 }, { x: 1, y: 1 }]
const inset = 8
const size = 256
const span = size - inset * 2

export default function ToneCurveEditor({ curve, onChange }: {
    curve: DevelopCurve
    onChange(curve: DevelopCurve): void
}) {
    const [channel, setChannel] = useState<Channel>('master')
    const [selected, setSelected] = useState<number | null>(null)
    const canvas = useRef<HTMLCanvasElement>(null)
    const drag = useRef<number | null>(null)
    const points = curve[channel]?.length ? curve[channel]! : identity
    const color = channels.find(entry => entry.id === channel)!.color

    useEffect(() => {
        const ctx = canvas.current?.getContext('2d')
        if (!ctx) return
        ctx.fillStyle = '#20262e'
        ctx.fillRect(0, 0, size, size)
        ctx.strokeStyle = '#3c4652'
        for (let i = 0; i <= 4; i++) {
            const at = inset + span * i / 4
            ctx.beginPath()
            ctx.moveTo(at, inset)
            ctx.lineTo(at, size - inset)
            ctx.moveTo(inset, at)
            ctx.lineTo(size - inset, at)
            ctx.stroke()
        }
        ctx.beginPath()
        ctx.moveTo(inset, size - inset)
        ctx.lineTo(size - inset, inset)
        ctx.stroke()
        ctx.beginPath()
        points.forEach(point => ctx.lineTo(inset + point.x * span, size - inset - point.y * span))
        ctx.strokeStyle = color
        ctx.stroke()
        points.forEach((point, index) => {
            ctx.beginPath()
            ctx.arc(inset + point.x * span, size - inset - point.y * span, index === selected ? 5 : 3, 0, 2 * Math.PI)
            ctx.fillStyle = color
            ctx.fill()
        })
    }, [points, color, selected])

    const write = (values: CurvePoint[]) => onChange({ ...curve, [channel]: values })
    const remove = () => {
        if (selected === null || selected === 0 || selected === points.length - 1) return
        write(points.filter((_, index) => index !== selected))
        setSelected(null)
    }
    const position = (e: React.PointerEvent<HTMLCanvasElement>): CurvePoint => {
        const box = e.currentTarget.getBoundingClientRect()
        return { x: clamp(((e.clientX - box.left) * size / box.width - inset) / span, 0, 1),
            y: clamp((size - inset - (e.clientY - box.top) * size / box.height) / span, 0, 1) }
    }

    return <div className='PhotoColorGrading-curve'>
        <div className='PhotoColorGrading-curveActions'>
            {channels.map(({ id, label }) => <button key={id} type='button' className='PhotoColorGrading-textButton'
                aria-pressed={channel === id} onClick={() => { setChannel(id); setSelected(null) }}>{label}</button>)}
            <button type='button' className='PhotoColorGrading-textButton' onClick={() => { write([]); setSelected(null) }}>Reset</button>
        </div>
        <canvas ref={canvas} width={size} height={size} aria-label={`${channel} point curve`} tabIndex={0}
            onKeyDown={e => {
                if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove() }
            }}
            onPointerDown={e => {
                if (e.button !== 0) return
                const point = position(e)
                let index = points.findIndex(p => Math.abs(p.x - point.x) < 0.035 && Math.abs(p.y - point.y) < 0.045)
                if (index < 0) {
                    index = points.findIndex(p => p.x > point.x)
                    if (index <= 0 || points.length >= 32 || point.x - points[index - 1].x < 0.005 || points[index].x - point.x < 0.005) return
                    write([...points.slice(0, index), point, ...points.slice(index)])
                }
                e.currentTarget.setPointerCapture(e.pointerId)
                drag.current = index
                setSelected(index)
            }}
            onPointerMove={e => {
                const index = drag.current
                if (index === null || !points[index]) return
                const point = position(e)
                const x = index === 0 || index === points.length - 1 ? points[index].x
                    : clamp(point.x, points[index - 1].x + 0.005, points[index + 1].x - 0.005)
                write(points.map((p, i) => i === index ? { x, y: point.y } : p))
            }}
            onLostPointerCapture={() => { drag.current = null }} />
        <button type='button' className='PhotoColorGrading-textButton'
            disabled={selected === null || selected === 0 || selected === points.length - 1}
            onClick={remove}>Remove point</button>
    </div>
}

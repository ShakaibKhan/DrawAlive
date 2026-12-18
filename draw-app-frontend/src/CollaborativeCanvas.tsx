import { useRef, useEffect, useState, useCallback, type MouseEvent } from 'react';
import useWebSocketImport from 'react-use-websocket';

const useWebSocket =
    typeof useWebSocketImport === 'function'
        ? useWebSocketImport
        : (useWebSocketImport as unknown as { default: typeof useWebSocketImport }).default;

const COLOUR_PALETTE = [
    '#FFFFFF', '#E4E4E4', '#888888', '#222222',
    '#FFA7D1', '#E50000', '#E59500', '#A06A42',
    '#E5D900', '#94E044', '#02BE01', '#00D3DD',
    '#0083C7', '#0000EA', '#CF6EE4', '#820080',
];        

const GRID_SIZE = 100;

export default function PlaceCanvas() {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const canvasCtxRef = useRef<CanvasRenderingContext2D | null>(null);

    const [selected, setSelected] = useState(5);
    const [zoom, setZoom] = useState(6);
    const [hover, setHover] = useState<{x: number; y: number} | null>(null);
    const [cooldownUntil, setCooldownUntil] = useState(0);
    const [now, setNow] = useState(Date.now());
    const [clearAt, setClearAt] = useState(0);

    const paint = useCallback((x: number, y: number, colourIdx: number) => {
        const cntx = canvasCtxRef.current;

        if (!cntx) return;
        cntx.fillStyle = COLOUR_PALETTE[colourIdx] ?? COLOUR_PALETTE[0];
        cntx.fillRect(x, y, 1, 1);

    }, []);

    const{ sendMessage, readyState } = useWebSocket(import.meta.env.VITE_WEBSOCKET_SERVER, {
        shouldReconnect: () => true,
        reconnectAttempts: 10,
        reconnectInterval: 3000,
        onMessage: (ev) => {
            const msg = JSON.parse(ev.data);

            switch(msg.type) {
                case 'snapshot': {
                    const bytes = Uint8Array.from(atob(msg.payload.data), (c) => c.charCodeAt(0));
                    const weight = msg.payload.width as number;

                    for (let i =0; i < bytes.length; i++) {
                        paint(i % weight, Math.floor(i / weight), bytes[i]);
                    }
                    setClearAt(Date.now() + (msg.payload.clearsInMs as number));
                    break;
                } 
                case 'pixel':
                    paint(msg.payload.x, msg.payload.y, msg.payload.colour);
                    break;
                case 'cooldown':
                    setCooldownUntil(Date.now() + msg.payload.ms);
                    break;
                case 'clear': {
                    const cntx = canvasCtxRef.current;
                    if (cntx) {
                        cntx.fillStyle = COLOUR_PALETTE[0];
                        cntx.fillRect(0, 0, GRID_SIZE, GRID_SIZE);
                    }
                    setClearAt(Date.now() + (msg.payload.ms as number));
                    break;
                }
            }
        },
    });

    useEffect(() => {
        const canvas = canvasRef.current!;
        canvas.width = GRID_SIZE;
        canvas.height = GRID_SIZE;
        const cntx = canvas.getContext('2d')!;
        cntx.fillStyle = COLOUR_PALETTE[0];
        cntx.fillRect(0, 0, GRID_SIZE, GRID_SIZE);

        canvasCtxRef.current = cntx;

    }, []);

    useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), 250);
        return () => clearInterval(id);
    }, []);

    const toCell = (event: MouseEvent<HTMLCanvasElement>) => {
        const rect = canvasRef.current!.getBoundingClientRect();
        return {
            x: Math.floor(((event.clientX - rect.left) / rect.width) * GRID_SIZE),
            y: Math.floor(((event.clientY - rect.top) / rect.height) * GRID_SIZE),
        };
    };

    const remaining = Math.max(0, cooldownUntil - now);
    const clearsIn = Math.max(0, Math.ceil((clearAt - now) / 1000));
    const clearLabel = `${Math.floor(clearsIn / 60)}:${String(clearsIn % 60).padStart(2, '0')}`;
    const canPlace = remaining === 0 && readyState === 1;

    const place = (event: MouseEvent<HTMLCanvasElement>) => {
        if (!canPlace) return;
        const {x, y} = toCell(event)

        if (x < 0 || y < 0 || x >= GRID_SIZE || y >= GRID_SIZE) return;
        sendMessage(JSON.stringify({type: 'place', payload: {x, y, colour: selected}}));
    };

    return (
        <div style={{ padding: 20, fontFamily: 'sans-serif', textAlign: 'center' }}>
            <h2>DRAWALIVE</h2>

            <div style={{ marginBottom: 10 }}>
                {readyState === 1 ? '● Connected' : '○ Offline'} ·{' '}
                {canPlace ? 'Ready to place' : `Next pixel in ${Math.ceil(remaining / 1000)}s`}
                {hover && ` · (${hover.x}, ${hover.y})`}
                {' · '}Canvas clears in {clearLabel}
            </div>

            <div style={{ overflow: 'auto', display: 'inline-block', maxWidth: '100%', border: '2px solid #333' }}>
                <canvas
                    ref={canvasRef}
                    onClick={place}
                    onMouseMove={(ev) => setHover(toCell(ev))}
                    onMouseLeave={() => setHover(null)}
                    style={{
                        width: GRID_SIZE * zoom,
                        height: GRID_SIZE * zoom,
                        imageRendering: 'pixelated',
                        cursor: canPlace ? 'crosshair' : 'not-allowed',
                        display: 'block',
                    }}
                />
            </div>

            <div style={{ display: 'flex', justifyContent: 'center', flexWrap: 'wrap', gap: 6, marginTop: 12 }}>
                {COLOUR_PALETTE.map((c, i) => (
                    <button
                        key={c}
                        onClick={() => setSelected(i)}
                        aria-label={`Colour ${i}`}
                        style={{
                            width: 32, height: 32, background: c, cursor: 'pointer',
                            border: i === selected ? '3px solid #0070f3' : '1px solid #999',
                            borderRadius: 4,
                        }}
                    />
                ))}
            </div>

            <div style={{ marginTop: 12 }}>
                Zoom: <input type="range" min={2} max={16} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} />
            </div>
        </div>
    );
}
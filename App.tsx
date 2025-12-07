import React, { useState, useEffect, useRef, useCallback } from 'react';
import { GoogleGenAI, LiveServerMessage, Modality, Type, FunctionDeclaration } from '@google/genai';
import gsap from 'gsap';
import { LampState } from './types';

// --- Audio Utils ---

async function decodeAudioData(
  data: Uint8Array,
  ctx: AudioContext,
  sampleRate: number,
  numChannels: number,
): Promise<AudioBuffer> {
  const dataInt16 = new Int16Array(data.buffer);
  const frameCount = dataInt16.length / numChannels;
  const buffer = ctx.createBuffer(numChannels, frameCount, sampleRate);

  for (let channel = 0; channel < numChannels; channel++) {
    const channelData = buffer.getChannelData(channel);
    for (let i = 0; i < frameCount; i++) {
      channelData[i] = dataInt16[i * numChannels + channel] / 32768.0;
    }
  }
  return buffer;
}

function encode(bytes: Uint8Array) {
  let binary = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function decode(base64: string) {
  const binaryString = atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

function createBlob(data: Float32Array): { data: string; mimeType: string } {
  const l = data.length;
  const int16 = new Int16Array(l);
  for (let i = 0; i < l; i++) {
    int16[i] = data[i] * 32768;
  }
  return {
    data: encode(new Uint8Array(int16.buffer)),
    mimeType: 'audio/pcm;rate=16000',
  };
}

// --- Sound Effects ---

const playSwitchSound = (turningOn: boolean) => {
  try {
    const AudioContext = window.AudioContext || (window as any).webkitAudioContext;
    const ctx = new AudioContext();
    const t = ctx.currentTime;

    // Main Switch Mechanism (Click/Clunk)
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    
    osc.connect(gain);
    gain.connect(ctx.destination);

    if (turningOn) {
      // "Snap" - High pitch click
      osc.type = 'sine';
      osc.frequency.setValueAtTime(2000, t);
      osc.frequency.exponentialRampToValueAtTime(100, t + 0.08);
      
      gain.gain.setValueAtTime(0.15, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
      
      osc.start(t);
      osc.stop(t + 0.1);

      // "Hum" - Subtle electrical swell
      const humOsc = ctx.createOscillator();
      const humGain = ctx.createGain();
      humOsc.connect(humGain);
      humGain.connect(ctx.destination);
      
      humOsc.type = 'sine';
      humOsc.frequency.value = 50; // Mains hum
      
      humGain.gain.setValueAtTime(0, t);
      humGain.gain.linearRampToValueAtTime(0.03, t + 0.05); // Fade in
      humGain.gain.exponentialRampToValueAtTime(0.001, t + 0.6); // Long fade out
      
      humOsc.start(t);
      humOsc.stop(t + 0.6);

    } else {
      // "Clunk" - Low pitch thud
      osc.type = 'square'; // Mechanical feel
      osc.frequency.setValueAtTime(150, t);
      osc.frequency.exponentialRampToValueAtTime(40, t + 0.1);
      
      gain.gain.setValueAtTime(0.1, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
      
      osc.start(t);
      osc.stop(t + 0.1);
    }

  } catch (e) {
    console.error("Audio generation failed", e);
  }
};

// --- Tool Definitions ---

const controlLightFunction: FunctionDeclaration = {
  name: 'controlLight',
  parameters: {
    type: Type.OBJECT,
    description: 'Turn the lamp on or off based on user request.',
    properties: {
      isOn: {
        type: Type.BOOLEAN,
        description: 'True to turn the light on, false to turn it off.',
      },
    },
    required: ['isOn'],
  },
};

const setColorTemperatureFunction: FunctionDeclaration = {
  name: 'setColorTemperature',
  parameters: {
    type: Type.OBJECT,
    description: 'Set the color temperature of the light (warm, neutral, or cool).',
    properties: {
      temperature: {
        type: Type.STRING,
        enum: ['warm', 'neutral', 'cool'],
        description: 'The desired color temperature.',
      },
    },
    required: ['temperature'],
  },
};

// --- Main App Component ---

export default function App() {
  const [isOn, setIsOn] = useState(false);
  const [colorTemp, setColorTemp] = useState<'warm' | 'neutral' | 'cool'>('warm');
  const [connected, setConnected] = useState(false);
  
  // Rope Physics State
  const [isDragging, setIsDragging] = useState(false);
  // We use a Ref for logic inside the animation loop to avoid closure staleness
  const isDraggingRef = useRef(false);
  
  // ropeEnd is the vector from the attachment point (ROPE_START)
  // Default resting position is {x: 0, y: 80} (hanging 80px down)
  const [ropeEnd, setRopeEnd] = useState({ x: 0, y: 80 });
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });

  // Physics Refs for Animation Loop
  const velocityRef = useRef({ x: 0, y: 0 });
  const ropePosRef = useRef({ x: 0, y: 80 });
  const requestRef = useRef<number | null>(null);

  // Refs
  const audioContextRef = useRef<AudioContext | null>(null);
  const inputContextRef = useRef<AudioContext | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const sessionPromiseRef = useRef<Promise<any> | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  
  // GSAP Refs
  const formContainerRef = useRef<HTMLDivElement>(null);
  const formElementsRef = useRef<Array<HTMLElement | null>>([]);

  // --- GSAP Animations ---
  
  useEffect(() => {
    // Clear previous refs array
    formElementsRef.current = formElementsRef.current.slice(0, 0);

    if (isOn) {
      // Animate In
      gsap.to(formContainerRef.current, {
        autoAlpha: 1,
        y: 0,
        scale: 1,
        duration: 0.8,
        ease: "power3.out"
      });
      
      // Delay interaction for cleaner entrance
      if (formElementsRef.current.length > 0) {
        gsap.fromTo(formElementsRef.current.filter(Boolean), 
          { y: 20, opacity: 0 },
          { 
            y: 0, 
            opacity: 1, 
            duration: 0.5, 
            stagger: 0.08, 
            ease: "power2.out",
            delay: 0.3
          }
        );
      }
    } else {
      // Animate Out
      gsap.to(formContainerRef.current, {
        autoAlpha: 0,
        y: 20,
        scale: 0.98,
        duration: 0.4,
        ease: "power2.in"
      });
    }
  }, [isOn]);

  // --- Gemini Live Connection ---
  
  const connectToGemini = useCallback(async () => {
    if (connected) return;

    // Initialize Audio Contexts on user interaction (handled in pointerDown)
    const inputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
    const outputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
    inputContextRef.current = inputCtx;
    audioContextRef.current = outputCtx;

    // Get Mic Stream
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      console.error("Microphone access denied", e);
      return;
    }

    const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
    
    const config = {
      model: 'gemini-2.5-flash-native-audio-preview-09-2025',
      callbacks: {
        onopen: () => {
          setConnected(true);
          console.log('Gemini Live Connected');

          // Process Input Audio
          const source = inputCtx.createMediaStreamSource(stream);
          const processor = inputCtx.createScriptProcessor(4096, 1, 1);
          
          processor.onaudioprocess = (e) => {
            const inputData = e.inputBuffer.getChannelData(0);
            const blob = createBlob(inputData);
            sessionPromiseRef.current?.then((session) => {
              session.sendRealtimeInput({ media: blob });
            });
          };

          source.connect(processor);
          processor.connect(inputCtx.destination);
        },
        onmessage: async (message: LiveServerMessage) => {
          const audioData = message.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
          if (audioData && outputCtx) {
            const audioBuffer = await decodeAudioData(
              decode(audioData),
              outputCtx,
              24000,
              1
            );
            
            const src = outputCtx.createBufferSource();
            src.buffer = audioBuffer;
            src.connect(outputCtx.destination);
            
            const now = outputCtx.currentTime;
            const startTime = Math.max(now, nextStartTimeRef.current);
            src.start(startTime);
            nextStartTimeRef.current = startTime + audioBuffer.duration;
          }

          if (message.toolCall) {
             const functionCalls = message.toolCall.functionCalls;
             if (functionCalls) {
               for (const call of functionCalls) {
                 if (call.name === 'controlLight') {
                   const shouldBeOn = (call.args as any).isOn;
                   setIsOn(shouldBeOn);
                   playSwitchSound(shouldBeOn); // Play sound on voice activation
                   sessionPromiseRef.current?.then(session => {
                     session.sendToolResponse({
                       functionResponses: {
                         id: call.id,
                         name: call.name,
                         response: { result: 'ok' }
                       }
                     });
                   });
                 } else if (call.name === 'setColorTemperature') {
                   const temp = (call.args as any).temperature;
                   setColorTemp(temp);
                   // If setting temp, usually implies turning it on if it's off
                   if (!isOn) {
                     setIsOn(true);
                     playSwitchSound(true); // Play sound if turning on
                   }
                   
                   sessionPromiseRef.current?.then(session => {
                     session.sendToolResponse({
                       functionResponses: {
                         id: call.id,
                         name: call.name,
                         response: { result: `Color temperature set to ${temp}` }
                       }
                     });
                   });
                 }
               }
             }
          }
        },
        onclose: () => {
          setConnected(false);
        },
        onerror: (err: any) => {
          console.error('Gemini Error', err);
          setConnected(false);
        }
      },
      config: {
        responseModalities: [Modality.AUDIO],
        tools: [{ functionDeclarations: [controlLightFunction, setColorTemperatureFunction] }],
        systemInstruction: "You are a helpful smart home assistant inside a cute standing lamp. The user pulls a rope to turn you on. When the user asks to turn the light on/off or change the color temperature (warm, neutral, cool), call the appropriate functions. Be concise, warm, and cheerful."
      }
    };

    sessionPromiseRef.current = ai.live.connect(config);
  }, [connected, isOn]);

  // --- Physics & Interaction ---
  
  const LAMP_X = 120; // Moved left
  const LAMP_SHADE_Y = 220;
  // Attachment point of the rope
  const ROPE_START_X = LAMP_X + 40;
  const ROPE_START_Y = LAMP_SHADE_Y + 70;
  const REST_LENGTH = 80;

  // Spring Physics Constants
  const SPRING_STIFFNESS = 0.08; // Slightly snappier
  const DAMPING = 0.82; 

  // Animation Loop for Physics
  const animatePhysics = useCallback(() => {
    // CRITICAL FIX: Use Ref instead of state to avoid stale closures in RAF loop
    if (isDraggingRef.current) return;

    // Current physics state
    let { x, y } = ropePosRef.current;
    let { x: vx, y: vy } = velocityRef.current;

    // Target (rest position)
    const targetX = 0;
    const targetY = REST_LENGTH;

    // Spring Force (Hooke's Law: F = -k * x)
    const ax = (targetX - x) * SPRING_STIFFNESS;
    const ay = (targetY - y) * SPRING_STIFFNESS;

    // Apply acceleration to velocity
    vx += ax;
    vy += ay;

    // Apply damping (friction)
    vx *= DAMPING;
    vy *= DAMPING;

    // Update position
    x += vx;
    y += vy;

    // Stop animation if settled to save CPU
    if (Math.abs(vx) < 0.01 && Math.abs(vy) < 0.01 && Math.abs(x - targetX) < 0.1 && Math.abs(y - targetY) < 0.1) {
      ropePosRef.current = { x: targetX, y: targetY };
      setRopeEnd({ x: targetX, y: targetY });
      if (requestRef.current) cancelAnimationFrame(requestRef.current);
      requestRef.current = null;
      return;
    }

    ropePosRef.current = { x, y };
    velocityRef.current = { x: vx, y: vy };
    setRopeEnd({ x, y });

    requestRef.current = requestAnimationFrame(animatePhysics);
  }, []); // Remove dependency on isDragging state


  // Helper to convert screen coordinates to SVG coordinates
  const getSVGPoint = (clientX: number, clientY: number) => {
    if (!svgRef.current) return { x: 0, y: 0 };
    const pt = svgRef.current.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    // We use the inverse matrix to map screen pixels back to SVG drawing units
    return pt.matrixTransform(svgRef.current.getScreenCTM()?.inverse());
  };
  
  const handlePointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    
    // Stop physics animation if running
    if (requestRef.current) {
      cancelAnimationFrame(requestRef.current);
      requestRef.current = null;
    }

    // Connect to voice on first interaction
    if (!connected) {
      connectToGemini();
    }

    const target = e.currentTarget as Element;
    target.setPointerCapture(e.pointerId);
    
    setIsDragging(true);
    isDraggingRef.current = true;

    const svgPoint = getSVGPoint(e.clientX, e.clientY);
    const ballX = ROPE_START_X + ropeEnd.x;
    const ballY = ROPE_START_Y + ropeEnd.y;
    
    // Sync ref to state
    ropePosRef.current = ropeEnd;
    velocityRef.current = { x: 0, y: 0 }; // Reset velocity

    setDragOffset({
      x: svgPoint.x - ballX,
      y: svgPoint.y - ballY
    });
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!isDragging) return;
    e.preventDefault();
    
    const svgPoint = getSVGPoint(e.clientX, e.clientY);

    // Apply offset to get the intended center position of the ball
    const targetX = svgPoint.x - dragOffset.x;
    const targetY = svgPoint.y - dragOffset.y;
    
    // Calculate vector from origin (ROPE_START)
    const dx = targetX - ROPE_START_X;
    const dy = targetY - ROPE_START_Y;
    
    // Constraint: Rope can't be shorter than 0 (can't go above attachment point)
    let finalX = dx;
    let finalY = Math.max(0, dy);
    
    // Soft Elastic limit
    // Instead of a hard clamp, we use a log-based compression for "stretchy" feel at the limit
    const maxLen = 300;
    const currentLen = Math.sqrt(finalX*finalX + finalY*finalY);
    
    if (currentLen > maxLen) {
      // Calculate how much we are over
      const overflow = currentLen - maxLen;
      // Dampen the overflow (rubber band effect)
      const dampenedOverflow = overflow * 0.2; 
      const newLen = maxLen + dampenedOverflow;
      const ratio = newLen / currentLen;
      
      finalX = finalX * ratio;
      finalY = finalY * ratio;
    }

    // Update both State (for render) and Ref (for physics continuity)
    const newPos = { x: finalX, y: finalY };
    setRopeEnd(newPos);
    ropePosRef.current = newPos;
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!isDragging) return;
    
    setIsDragging(false);
    isDraggingRef.current = false;
    
    const target = e.currentTarget as Element;
    try {
      target.releasePointerCapture(e.pointerId);
    } catch (err) {
      // Ignore
    }

    // Toggle threshold
    if (ropeEnd.y > 150) {
      const nextState = !isOn;
      setIsOn(nextState);
      playSwitchSound(nextState);
    }
    
    // Start Spring Physics Loop
    requestRef.current = requestAnimationFrame(animatePhysics);
  };
  
  // Cleanup animation on unmount
  useEffect(() => {
    return () => {
      if (requestRef.current) cancelAnimationFrame(requestRef.current);
    };
  }, []);

  // Rope Curve Generation
  const generateRopePath = () => {
    const startX = ROPE_START_X;
    const startY = ROPE_START_Y;
    
    const endX = startX + ropeEnd.x;
    const endY = startY + ropeEnd.y;
    
    const dx = endX - startX;
    const dy = endY - startY;
    const dist = Math.sqrt(dx*dx + dy*dy);
    
    const midX = (startX + endX) / 2;
    const midY = (startY + endY) / 2;

    // Advanced Physics Bezier
    
    // 1. Static Sag (Catenary Effect)
    // The rope behaves like a long cord (approx 300px visual length).
    // If distance < 300, it sags significantly.
    const ropeVisualLen = 300; 
    
    // Calculate tightness (0 = very loose, 1 = fully taut)
    const tightness = Math.min(1, Math.max(0, dist / ropeVisualLen));
    
    // Use cubic easing for the sag factor: remains saggy for longer, only straightens at the very end.
    // (1 - tightness^3) keeps the curve deep until close to full extension.
    const curvePower = 1 - Math.pow(tightness, 3);
    const maxSag = 70; // Deep sag when loose
    const sagY = maxSag * curvePower;
    
    // 2. Dynamic Inertia (Whip/Wave effect)
    // When bouncing (velocity is non-zero), lag the control point behind movement.
    const vx = velocityRef.current.x;
    
    // Inertia factor determines how much the "belly" of the rope lags behind the endpoint
    const inertiaFactor = 1.5; 
    const dragX = -vx * inertiaFactor;

    // Control point position
    const cx = midX + dragX;
    const cy = midY + sagY;

    return `M ${startX} ${startY} Q ${cx} ${cy} ${endX} ${endY}`;
  };

  // --- Dynamic Styles ---

  const bgColor = isOn ? 'bg-[#F2F4F7]' : 'bg-[#171717]';
  const textColor = isOn ? 'text-slate-800' : 'text-slate-200';

  const addToRefs = (el: HTMLElement | null) => {
    if (el && !formElementsRef.current.includes(el)) {
      formElementsRef.current.push(el);
    }
  };

  // --- Dynamic Color Props ---
  const getBulbColor = () => {
    switch(colorTemp) {
      case 'cool': return { inner: 'rgba(200, 230, 255, 1)', outer: 'rgba(200, 230, 255, 0)' };
      case 'neutral': return { inner: 'rgba(255, 255, 255, 1)', outer: 'rgba(255, 255, 255, 0)' };
      case 'warm': default: return { inner: 'rgba(255, 200, 80, 1)', outer: 'rgba(255, 215, 0, 0)' };
    }
  };

  const getShadeColor = () => {
    switch(colorTemp) {
      case 'cool': return { start: '#E6F4FF', end: '#B3D4FF', off: '#334155' };
      case 'neutral': return { start: '#FFFFFF', end: '#E5E5E5', off: '#475569' };
      case 'warm': default: return { start: '#FFF5E1', end: '#FFD700', off: '#3F3F46' };
    }
  };
  
  const getAmbientGradient = () => {
     switch(colorTemp) {
      case 'cool': return `radial-gradient(circle at ${LAMP_X}px ${LAMP_SHADE_Y}px, rgba(200, 230, 255, 0.4) 0%, rgba(200, 230, 255, 0.05) 50%, transparent 80%)`;
      case 'neutral': return `radial-gradient(circle at ${LAMP_X}px ${LAMP_SHADE_Y}px, rgba(255, 255, 255, 0.4) 0%, rgba(255, 255, 255, 0.05) 50%, transparent 80%)`;
      case 'warm': default: return `radial-gradient(circle at ${LAMP_X}px ${LAMP_SHADE_Y}px, rgba(255, 223, 0, 0.4) 0%, rgba(255, 223, 0, 0.05) 50%, transparent 80%)`;
    }
  }

  const bulbColors = getBulbColor();
  const shadeColors = getShadeColor();

  return (
    <div className={`relative w-full h-screen overflow-hidden transition-colors duration-1000 ease-in-out ${bgColor} ${textColor} flex`}>
      
      {/* --- Styles for Animations --- */}
      <style>{`
        @keyframes float-up {
          0% { transform: translate(0, 0) scale(0.8); opacity: 0; }
          20% { opacity: 1; }
          100% { transform: translate(20px, -40px) scale(1.5); opacity: 0; }
        }
      `}</style>

      {/* --- SVG Layer --- */}
      <div className="absolute inset-0 z-20 pointer-events-none">
        <svg 
          ref={svgRef}
          className="w-full h-full pointer-events-auto"
        >
          <defs>
             <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
               <feGaussianBlur stdDeviation="20" result="coloredBlur" />
               <feMerge>
                 <feMergeNode in="coloredBlur" />
                 <feMergeNode in="SourceGraphic" />
               </feMerge>
             </filter>
             
             {/* Dynamic Light Gradient */}
             <radialGradient id="bulbGradient" cx="0.5" cy="0.5" r="0.5">
                <stop offset="0%" stopColor={bulbColors.inner} />
                <stop offset="100%" stopColor={bulbColors.outer} />
             </radialGradient>

             {/* Metallic Pole Gradient */}
             <linearGradient id="poleGradient" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#1a1a1a" />
                <stop offset="30%" stopColor="#4a4a4a" />
                <stop offset="50%" stopColor="#7a7a7a" />
                <stop offset="70%" stopColor="#4a4a4a" />
                <stop offset="100%" stopColor="#1a1a1a" />
             </linearGradient>

             {/* Base Gradient */}
             <radialGradient id="baseGradient" cx="50%" cy="50%" r="50%">
               <stop offset="0%" stopColor="#4a4a4a" />
               <stop offset="80%" stopColor="#1a1a1a" />
               <stop offset="100%" stopColor="#0a0a0a" />
             </radialGradient>

             {/* Shade Gradient */}
             <linearGradient id="shadeGradientOn" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor={shadeColors.end} stopOpacity="0.9"/>
                <stop offset="50%" stopColor={shadeColors.start} stopOpacity="0.95" />
                <stop offset="100%" stopColor={shadeColors.end} stopOpacity="0.9"/>
             </linearGradient>

             <linearGradient id="shadeGradientOff" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#1e293b" />
                <stop offset="50%" stopColor="#334155" />
                <stop offset="100%" stopColor="#1e293b" />
             </linearGradient>
          </defs>

          {/* --- Standing Lamp --- */}
          <g transform={`translate(${LAMP_X}, ${LAMP_SHADE_Y})`}> 
            
            {/* Pole (Cylinder) */}
            <rect x="-8" y="0" width="16" height="600" fill="url(#poleGradient)" />
            
            {/* Base (3D Disc) */}
            <g transform="translate(0, 600)">
              {/* Floor Shadow */}
              <ellipse cx="0" cy="10" rx="90" ry="20" fill="black" opacity="0.4" filter="blur(8px)" />
              {/* Main Base */}
              <ellipse cx="0" cy="0" rx="70" ry="15" fill="url(#baseGradient)" />
              <ellipse cx="0" cy="-3" rx="55" ry="10" fill="#333" />
              {/* Connector */}
              <path d="M-15 -3 L-10 -20 L10 -20 L15 -3 Z" fill="#222" />
            </g>

            {/* Lamp Shade Group */}
            {/* Inner Back Shade (Visible when on) */}
            <path 
              d="M-50 -150 L50 -150 L80 0 L-80 0 Z" 
              fill={isOn ? shadeColors.end : "#111"}
              opacity={isOn ? 0.6 : 1}
            />

            {/* Light Bulb (Inside) */}
             <g transform="translate(0, -60)">
               <circle r="25" fill={isOn ? "white" : "#222"} filter={isOn ? "url(#glow)" : ""} opacity={isOn ? 1 : 0.2}/>
               {isOn && <circle r="35" fill={`url(#bulbGradient)`} opacity="0.6" />}
             </g>

            {/* Outer Front Shade */}
            <path 
              d="M-50 -150 Q0 -160 50 -150 L80 0 Q0 15 -80 0 Z" 
              fill={isOn ? "url(#shadeGradientOn)" : "url(#shadeGradientOff)"} 
              filter={isOn ? "url(#glow)" : ""}
              className="transition-colors duration-1000"
            />
            
            {/* Top Rim */}
            <ellipse cx="0" cy="-150" rx="50" ry="5" fill="#1a1a1a" />
            
            {/* Face (On Top of Shade) */}
            <g transform="translate(0, -75)">
               {isOn ? (
                <g>
                   <circle cx="-20" cy="-5" r="6" fill="#333" opacity="0.8" />
                   <circle cx="20" cy="-5" r="6" fill="#333" opacity="0.8" />
                   <path d="M-10 10 Q0 20 10 10" stroke="#333" strokeWidth="3" fill="none" strokeLinecap="round" opacity="0.8" />
                </g>
               ) : (
                <g>
                   <path d="M-25 0 Q-20 -5 -15 0" stroke="#94a3b8" strokeWidth="3" fill="none" strokeLinecap="round" />
                   <path d="M15 0 Q20 -5 25 0" stroke="#94a3b8" strokeWidth="3" fill="none" strokeLinecap="round" />
                   <path d="M-5 15 Q0 15 5 15" stroke="#94a3b8" strokeWidth="3" fill="none" strokeLinecap="round" />
                   
                   {/* Floating Z Animation */}
                   <text x="35" y="-20" fontSize="18" fill="#94a3b8" style={{
                     animation: 'float-up 3s ease-in-out infinite',
                     transformBox: 'fill-box',
                     transformOrigin: 'center'
                   }}>z</text>
                   <text x="50" y="-35" fontSize="12" fill="#94a3b8" style={{
                     animation: 'float-up 4s ease-in-out infinite',
                     animationDelay: '1.5s',
                     transformBox: 'fill-box',
                     transformOrigin: 'center'
                   }}>z</text>
                </g>
               )}
            </g>
          </g>

          {/* --- Rope & Handle --- */}
          <path 
            d={generateRopePath()}
            stroke={isOn ? "#cbd5e1" : "#525252"}
            strokeWidth="3"
            fill="none"
            strokeLinecap="round"
            filter="drop-shadow(1px 1px 2px rgba(0,0,0,0.5))"
            style={{ pointerEvents: 'none' }} 
          />
          
          {/* Interactive Handle */}
          <g 
             transform={`translate(${ROPE_START_X + ropeEnd.x}, ${ROPE_START_Y + ropeEnd.y})`}
             className="cursor-grab active:cursor-grabbing" 
             style={{ touchAction: 'none' }}
             onPointerDown={handlePointerDown}
             onPointerMove={handlePointerMove}
             onPointerUp={handlePointerUp}
             onPointerCancel={handlePointerUp}
          >
             {/* Handle Shadow */}
             <circle r="16" fill="black" opacity="0.2" transform="translate(2, 2)" />
             {/* Handle Body */}
             <circle r="16" fill="#ef4444" />
             {/* Handle Highlight */}
             <circle r="12" cx="-4" cy="-4" fill="url(#bulbGradient)" opacity="0.3" />
          </g>
        </svg>
      </div>

      {/* --- Ambient Light Effect --- */}
      <div 
        className={`absolute inset-0 pointer-events-none transition-opacity duration-1000 ${isOn ? 'opacity-100' : 'opacity-0'}`}
        style={{
          background: getAmbientGradient()
        }}
      />

      {/* --- Left Column: Space for Lamp --- */}
      <div className="w-1/2 h-full hidden md:block"></div>

      {/* --- Right Column: Login Form --- */}
      <div className="w-full md:w-1/2 h-full flex items-center justify-center p-8 z-30 perspective-[1200px]">
        <div 
          ref={formContainerRef}
          className="w-full max-w-[400px] bg-white rounded-3xl shadow-[0_25px_60px_-15px_rgba(0,0,0,0.15)] overflow-hidden invisible border border-gray-100"
        >
          {/* Decorative Header Bar */}
          <div className="h-1.5 w-full bg-gradient-to-r from-indigo-500 via-purple-500 to-pink-500"></div>

          <div className="p-10">
            <div className="mb-8" ref={addToRefs}>
              <h2 className="text-3xl font-extrabold text-gray-900 mb-2">Hello Again!</h2>
              <p className="text-gray-500 text-sm font-medium">Welcome back, you've been missed.</p>
            </div>

            <form onSubmit={(e) => e.preventDefault()} className="space-y-5">
              
              <div ref={addToRefs}>
                 <input 
                   type="email" 
                   placeholder="Enter username" 
                   className="w-full bg-gray-50 hover:bg-gray-100 focus:bg-white text-gray-800 border-0 rounded-xl px-5 py-4 font-semibold outline-none ring-2 ring-transparent focus:ring-indigo-100 transition-all placeholder-gray-400"
                 />
              </div>

              <div ref={addToRefs}>
                 <input 
                   type="password" 
                   placeholder="Password" 
                   className="w-full bg-gray-50 hover:bg-gray-100 focus:bg-white text-gray-800 border-0 rounded-xl px-5 py-4 font-semibold outline-none ring-2 ring-transparent focus:ring-indigo-100 transition-all placeholder-gray-400"
                 />
              </div>

              <div className="flex items-center justify-end" ref={addToRefs}>
                 <a href="#" className="text-indigo-600 text-xs font-bold hover:text-indigo-800 transition-colors">Recovery Password</a>
              </div>

              <button 
                ref={addToRefs}
                className="w-full bg-gray-900 hover:bg-black text-white font-bold py-4 rounded-xl shadow-xl shadow-gray-900/10 transition-transform active:scale-95 text-base tracking-wide"
              >
                Sign In
              </button>
            </form>

            <div className="mt-8 grid grid-cols-3 gap-4 items-center" ref={addToRefs}>
               <div className="h-px bg-gray-200"></div>
               <span className="text-center text-xs font-bold text-gray-400 uppercase tracking-wider">Or continue</span>
               <div className="h-px bg-gray-200"></div>
            </div>

            <div className="mt-6 flex gap-4" ref={addToRefs}>
              <button className="flex-1 flex items-center justify-center h-12 rounded-xl border border-gray-200 hover:bg-gray-50 hover:border-gray-300 transition-all group">
                {/* Google SVG */}
                <svg className="w-5 h-5 group-hover:scale-110 transition-transform" viewBox="0 0 24 24">
                  <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/>
                  <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
                  <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
                  <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
                </svg>
              </button>
              <button className="flex-1 flex items-center justify-center h-12 rounded-xl border border-gray-200 hover:bg-gray-50 hover:border-gray-300 transition-all group">
                {/* Apple SVG */}
                <svg className="w-5 h-5 opacity-80 group-hover:scale-110 transition-transform" viewBox="0 0 24 24" fill="currentColor">
                   <path d="M17.05 20.28c-.98.95-2.05.88-3.08.4-1.09-.5-2.08-.48-3.24 0-1.44.62-2.2.44-3.06-.4C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.74 1.18 0 2.45-1.03 4.12-.74 1.83.24 3.23 1.25 4.09 2.56-3.6 1.8-3.03 7.22.47 8.64-.65 1.76-1.62 3.51-3.76 1.77zm-3.1-13.43c-1.85 0-3.14-1.63-3.41-3.17 1.83.07 3.63 1.55 3.41 3.17z"/>
                </svg>
              </button>
              <button className="flex-1 flex items-center justify-center h-12 rounded-xl border border-gray-200 hover:bg-gray-50 hover:border-gray-300 transition-all group">
                {/* Facebook SVG */}
                <svg className="w-5 h-5 opacity-80 group-hover:scale-110 transition-transform text-[#1877F2]" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M22.675 0H1.325C.593 0 0 .593 0 1.325v21.351C0 23.407.593 24 1.325 24H12.82v-9.294H9.692v-3.622h3.128V8.413c0-3.1 1.893-4.788 4.659-4.788 1.325 0 2.463.099 2.795.143v3.24l-1.918.001c-1.504 0-1.795.715-1.795 1.763v2.313h3.587l-.467 3.622h-3.12V24h6.116c.73 0 1.323-.593 1.323-1.325V1.325C24 .593 23.407 0 22.675 0z"/>
                </svg>
              </button>
            </div>
            
             <p className="mt-8 text-center text-xs font-medium text-gray-400" ref={addToRefs}>
               Not a member? <a href="#" className="text-gray-900 font-bold hover:underline">Register now</a>
             </p>
          </div>
        </div>
      </div>
    </div>
  );
}
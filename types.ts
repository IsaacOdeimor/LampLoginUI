export interface LampState {
  isOn: boolean;
  brightness: number; // 0 to 100
  colorTemperature: 'warm' | 'cool' | 'neutral';
}

export interface AudioContextRefs {
  inputAudioContext: AudioContext | null;
  outputAudioContext: AudioContext | null;
  inputSource: MediaStreamAudioSourceNode | null;
  processor: ScriptProcessorNode | null;
  outputNode: GainNode | null;
}

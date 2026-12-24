export type PieceColor = 'w' | 'b';
export type PieceType = 'p' | 'n' | 'b' | 'r' | 'q' | 'k';
export type CameraPreset = 'tactical' | 'top' | 'cinematic' | 'free';
export type GraphicsQuality = 0 | 1 | 2;
export type AiDifficulty = 0 | 1 | 2 | 3;

export interface LiveConfig {
  cinematic: boolean;
  autoFlip: boolean;
  quality: GraphicsQuality;
  musicEnabled: boolean;
  masterVolume: number;
}

export interface GameConfig extends LiveConfig {
  vsAi: boolean;
  playerColor: PieceColor;
  difficulty: AiDifficulty;
  cameraPreset: CameraPreset;
}

export interface MoveRecord {
  from: string;
  to: string;
  san: string;
  color: PieceColor;
  piece: PieceType;
  captured?: PieceType;
  promotion?: PieceType;
  flags: string;
}

export interface AiRequest {
  id: number;
  fen: string;
  difficulty: AiDifficulty;
}

export interface AiResponse {
  id: number;
  from: string;
  to: string;
  promotion?: PieceType;
}

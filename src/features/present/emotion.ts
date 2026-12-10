// The expression of a spoken line, as Avatar Link v1 names it (tik-choco-lab/protocol
// docs/data-contracts/docs/avatar-link-v1.md): a line that begins with one of these emoji
// asks the avatar for that expression. The emoji itself is neither read aloud nor shown.
export type Emotion = 'neutral' | 'happy' | 'angry' | 'sad' | 'relaxed' | 'surprised'

export const EMOTION_MARKS: Record<string, Emotion> = {
  '😊': 'happy', '😄': 'happy', '😆': 'happy', '🥰': 'happy', '😁': 'happy',
  '😢': 'sad', '😭': 'sad', '😞': 'sad',
  '😠': 'angry', '😡': 'angry',
  '😲': 'surprised', '😮': 'surprised', '😳': 'surprised',
  '😌': 'relaxed', '🙂': 'relaxed',
  '😐': 'neutral',
}

/** Takes off one mark at the very start of the line. */
export function splitEmotion(line: string): { emotion?: Emotion; text: string } {
  const [mark] = Array.from(line)
  const emotion = mark ? EMOTION_MARKS[mark] : undefined
  if (!emotion) return { text: line }
  return { emotion, text: line.slice(mark.length).replace(/^\uFE0F/, '').trimStart() }
}

/** The text to read aloud where no avatar takes the expressions: every line without its mark. */
export const withoutEmotionMarks = (text: string) => text.split('\n').map((line) => {
  const indent = /^\s*/.exec(line)![0]
  return indent + splitEmotion(line.slice(indent.length)).text
}).join('\n')

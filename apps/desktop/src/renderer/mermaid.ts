import mermaid from 'mermaid'

mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'strict',
  theme: 'base',
  darkMode: true,
  fontFamily: "'Barlow', system-ui, sans-serif",
  themeVariables: {
    fontSize: '14px',
    background: '#262624',
    primaryColor: '#000000',
    primaryBorderColor: '#ffffffa6',
    primaryTextColor: '#ffffff',
    secondaryColor: '#3a3a38',
    tertiaryColor: '#3a3a38',
    lineColor: '#ffffffcc',
    textColor: '#ffffff',
  },
})

let next = 0

/** The diagram as an SVG string. Rejects when the source does not parse, as it does while a reply is still streaming. */
export async function render(source: string): Promise<string> {
  await mermaid.parse(source)
  const { svg } = await mermaid.render(`mermaid-${next++}`, source)
  return svg
}

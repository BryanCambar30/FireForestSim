# FireForestSim

Sitio institucional en **AstroJS + TailwindCSS + JavaScript** para la simulación educativa de
propagación de incendios forestales.

## Páginas

- `/` — Inicio (hero institucional)
- `/simulador` — Simulador interactivo (controles + cuadrícula + estadísticas)
- `/acerca` — Acerca del proyecto
- `/ayuda` — Centro de ayuda y FAQ

## Puesta en marcha

Requiere Node.js 18+.

```bash
npm install
npm run dev
```

Luego abre `http://localhost:4321`.

Para generar la build de producción:

```bash
npm run build
npm run preview
```

## El simulador (`/simulador`)

El motor de simulación vive en `src/scripts/simulation.js` y se ejecuta enteramente en el
navegador (autómata celular sobre un `<canvas>`, sin backend).

Controles disponibles en el panel lateral:

- **Humedad (%)** y **Temperatura (°C)** — afectan la probabilidad de ignición de cada celda.
- **Velocidad y dirección del viento** — el fuego se propaga con más fuerza a favor del viento
  y se frena en contra.
- **Tipo de vegetación** (Seca, Viva, Muerta, Húmeda) — cada una tiene una inflamabilidad
  distinta; selecciona un tipo y usa la herramienta "Plantar" sobre la cuadrícula para pintarla.
- **Escala de la cuadrícula** (1m / 10m / 100m / 1km) — define cuántos metros representa cada
  celda, usado para calcular las hectáreas de "Fuego Activo".
- **Velocidad de la simulación** (1x, 2x, 3x, 4x) — controla la frecuencia de los pasos ("ticks")
  del autómata.
- **Deploy Simulation / Pausar / Reiniciar** — inicia, pausa/reanuda, y reinicia la cuadrícula a
  su estado inicial.

En la cuadrícula, la herramienta **Ignición** (activa por defecto) enciende una celda con un
clic; la herramienta **Plantar** pinta el tipo de vegetación seleccionado mientras arrastras el
cursor.

## Personalización de diseño

Los tokens de color, tipografía y espaciado viven en `tailwind.config.mjs` y replican el sistema
de diseño institucional (paleta terracota/verde bosque) definido para el proyecto.

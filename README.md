# 🔥 FireForestSim

Sitio institucional desarrollado con **AstroJS**, **TailwindCSS** y **JavaScript** para la simulación educativa de la propagación de incendios forestales.

---

# 🧠 Origen del proyecto

**FireForestSim** nace como una iniciativa académica de la **Universidad Nacional Autónoma de Honduras (UNAH)**, orientada al estudio del comportamiento y propagación de incendios forestales mediante simulaciones interactivas.

La idea original fue concebida por el **Ing. Ángel Josué Pacheco Erazo**, quien propuso desarrollar una herramienta visual que permitiera comprender los factores ambientales que influyen en la expansión del fuego.

Posteriormente, el **Ing. Bryan Fernando Cámbar Donaire** se integró al proyecto, aportando al **diseño del front-end** y al **desarrollo del código**, tanto en la interfaz como en los scripts necesarios para la simulación.

Todo el trabajo se realiza bajo la **supervisión del Ing. Ricardo Antonio López Rivera**, como parte del estudio institucional de la UNAH sobre incendios forestales y su impacto ambiental.

---

# 🎯 Propósito

El objetivo principal del proyecto es ofrecer una **simulación educativa e interactiva** que permita visualizar cómo variables como la humedad, temperatura, viento y tipo de vegetación afectan la propagación del fuego.

Esta herramienta busca servir como apoyo para la:

- Investigación científica.
- Docencia universitaria.
- Concientización ambiental.
- Comprensión del comportamiento de incendios forestales mediante modelos simplificados.

---

# ✨ Características principales

- 🌲 Simulación interactiva basada en autómatas celulares.
- 🌡️ Configuración de temperatura y humedad.
- 💨 Simulación de velocidad y dirección del viento.
- 🌿 Diferentes tipos de vegetación con distintos niveles de inflamabilidad.
- 📏 Escalado del terreno para representar diferentes tamaños de área.
- 📊 Estadísticas en tiempo real.
- 🎨 Interfaz moderna desarrollada con Astro y TailwindCSS.
- ⚡ Ejecución completamente en el navegador, sin necesidad de backend.

---

# 🗂️ Estructura del proyecto

```
FireForestSim/
│
├── public/
│   ├── images/
│   └── icons/
│
├── src/
│   ├── components/
│   ├── layouts/
│   ├── pages/
│   │   ├── index.astro
│   │   ├── simulador.astro
│   │   ├── acerca.astro
│   │   └── ayuda.astro
│   │
│   ├── scripts/
│   │   └── simulation.js
│   │
│   └── styles/
│
├── astro.config.mjs
├── tailwind.config.mjs
├── package.json
└── README.md
```

---

# 🧩 Páginas

| Ruta | Descripción |
|------|-------------|
| `/` | Página principal institucional |
| `/simulador` | Simulador interactivo |
| `/acerca` | Información del proyecto |
| `/ayuda` | Manual de uso y preguntas frecuentes |

---

# ⚙️ Requisitos

- Node.js **18 o superior**
- npm

---

# 🚀 Instalación

Clonar el repositorio:

```bash
git clone https://github.com/BryanCambar30/FireForestSim.git
```

Entrar al proyecto:

```bash
cd FireForestSim
```

Instalar dependencias:

```bash
npm install
```

Ejecutar en desarrollo:

```bash
npm run dev
```

Abrir:

```
http://localhost:4321
```

---

# 📦 Build de producción

```bash
npm run build
```

Previsualizar:

```bash
npm run preview
```

---

# 🔬 El simulador

El motor de simulación se encuentra en:

```
src/scripts/simulation.js
```

Toda la simulación ocurre del lado del cliente utilizando un **autómata celular** renderizado sobre un elemento **Canvas**.

No utiliza servidor ni procesamiento backend.

---

# 🎮 Controles disponibles

## 🌡️ Temperatura

Controla el nivel de calor del ambiente.

A mayor temperatura:

- Mayor probabilidad de ignición.
- Mayor velocidad de propagación.

---

## 💧 Humedad

Controla la humedad ambiental.

A mayor humedad:

- Disminuye la propagación.
- Reduce la probabilidad de que una celda se incendie.

---

## 💨 Viento

Se configura mediante:

- Velocidad
- Dirección

El fuego se propaga más rápidamente en la dirección del viento y disminuye su intensidad en sentido contrario.

---

## 🌿 Tipo de vegetación

El simulador permite seleccionar distintos tipos de vegetación.

Cada uno posee un nivel diferente de inflamabilidad.

Ejemplos:

- Vegetación seca
- Vegetación viva
- Vegetación muerta
- Vegetación húmeda

Una vez seleccionado un tipo, puede utilizarse la herramienta **Plantar** para pintar la cuadrícula.

---

## 📏 Escala del terreno

Permite representar cuánto espacio ocupa cada celda.

Opciones:

- 1 metro
- 10 metros
- 100 metros
- 1 kilómetro

Esta escala se utiliza para calcular las hectáreas afectadas por el incendio.

---

## ⚡ Velocidad de simulación

Se puede modificar la frecuencia con la que avanza el autómata celular.

Opciones:

- 1x
- 2x
- 3x
- 4x

---

## ▶️ Controles principales

- Deploy Simulation
- Pausar
- Reanudar
- Reiniciar

---

# 🖱️ Herramientas del simulador

## 🔥 Ignición

Herramienta activa por defecto.

Permite iniciar un incendio haciendo clic sobre cualquier celda.

---

## 🌲 Plantar

Permite pintar la cuadrícula con el tipo de vegetación seleccionado.

Puede utilizarse haciendo clic o arrastrando el cursor.

---

# 📊 Estadísticas

Durante la simulación se muestran indicadores como:

- Área quemada
- Fuego activo
- Número de iteraciones
- Estado de la simulación

Los cálculos consideran la escala seleccionada para convertir el área simulada en hectáreas.

---

# 🎨 Diseño

La interfaz utiliza un sistema de diseño basado en:

- TailwindCSS
- Variables personalizadas
- Paleta institucional de tonos tierra y verde bosque

La configuración principal puede encontrarse en:

```
tailwind.config.mjs
```

---

# 💻 Tecnologías utilizadas

- AstroJS
- TailwindCSS
- JavaScript (ES6)
- HTML5 Canvas
- CSS3

---

# 👥 Créditos institucionales

Proyecto desarrollado como parte del estudio académico de la **Universidad Nacional Autónoma de Honduras (UNAH)**.

### Integrantes

**[Ing. Ángel Josué Pacheco Erazo](https://github.com/Angelpe11)**

- Idea original
- Dirección conceptual

**[Ing. Bryan Fernando Cámbar Donaire](https://github.com/BryanCambar30)**

- Diseño del Front-End
- Desarrollo del código
- Implementación del simulador

**Ing. Ricardo Antonio López Rivera**

- Supervisión académica

---

# 📄 Licencia

Este proyecto fue desarrollado con fines **académicos, educativos y de investigación** dentro del marco institucional de la **Universidad Nacional Autónoma de Honduras (UNAH)**.

El código puede reutilizarse o adaptarse para proyectos educativos similares, siempre que se conserve la atribución correspondiente a los autores y supervisores del proyecto.

---

# 📸 Capturas del proyecto

Se recomienda agregar imágenes del simulador para facilitar la comprensión del funcionamiento.

Ejemplo:

```
docs/

├── home.png
├── simulator.png
├── controls.png
└── results.png
```

Y referenciarlas de la siguiente manera:

```markdown
## Página principal

![Inicio](docs/home.png)

## Simulador

![Simulador](docs/simulator.png)

## Panel de controles

![Controles](docs/controls.png)

## Resultados de la simulación

![Resultados](docs/results.png)
```

---

# 🔄 Flujo de uso

```text
Configurar parámetros
        │
        ▼
Seleccionar vegetación
        │
        ▼
Plantar vegetación
        │
        ▼
Iniciar ignición
        │
        ▼
Ejecutar simulación
        │
        ▼
Visualizar propagación
        │
        ▼
Analizar estadísticas
```
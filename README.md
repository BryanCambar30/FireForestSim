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

# 🆕 Versión 2

## ⏱️ Tiempo real estimado

Cada ciclo de la simulación equivale al tiempo que tarda el frente principal en cruzar una celda. La velocidad
de propagación se calcula con el **Forest Fire Danger Meter de McArthur** (según temperatura, humedad, viento y tipo
de vegetación). El panel *Monitoreo* muestra el tiempo real acumulado, por ejemplo: *"20 s de simulación a x2 ≈ 11 h"*,
y la equivalencia *1 s ≈ N min*. Los parámetros por vegetación (factor de sequía y carga de combustible) están en
`FUEL`, dentro de `src/scripts/fireBehavior.js`.

## 🗺️ Mapa y datos reales

Panel **Mapa y datos reales** (debajo del canvas):

- Imagen satelital (Esri) o calles (OpenStreetMap); el rectángulo naranja es el área que representa la cuadrícula.
- Búsqueda de lugares, ubicación del dispositivo o clic en el mapa para elegir el centro.
- **Cargar clima real**: humedad, temperatura y viento actuales (Open-Meteo) y pronóstico horario.
- **Importar relieve real**: elevación del terreno (DEM de ~90 m de resolución).

> Nota: el simulador usa la dirección **hacia la que sopla** el viento. La meteorología la reporta *desde* dónde
> sopla; la conversión se hace automáticamente al cargar el clima real.

> Google Earth no ofrece un visor embebible gratuito. Para usarlo habría que contratar Google Maps Platform
> (Map Tiles API) con clave y facturación; el proveedor de mapa se puede cambiar en `TILE_LAYERS` (`map.js`).

## 🚒 Plan de acción para brigadas

Con un incendio activo, **Generar plan** propone:

- **Táctica** según la longitud de llama (Byram; umbrales del USDA Forest Service).
- **Dónde empezar**: punto de anclaje en el talón del incendio y avance por los flancos.
- **Cortafuego** perpendicular al viento, por delante de la cabeza, según el tiempo de respuesta de la brigada.
- **Mejor ventana horaria** con el pronóstico real (si se cargó el clima).
- **Evaluar con Monte Carlo**: 30 simulaciones con y sin cortafuego para medir cuánto tiempo se gana.

Nuevas herramientas en el canvas: **Cortafuego** (elimina combustible) y **Apagar** (extingue celdas en llamas).

> Es una propuesta educativa. No sustituye el criterio de bomberos ni de la autoridad forestal.

## 🌬️ Viento variable

El viento ya no es fijo: la **velocidad y dirección configuradas son el viento medio**, y alrededor de él el viento
fluctúa en ráfagas y cambia de dirección, como en la realidad. Se modela con procesos de **Ornstein-Uhlenbeck**
(fluctuación con retorno a la media) en `src/scripts/wind.js`:

- **Velocidad**: ráfagas que duran minutos (τ ≈ 10 min), con σ = media × 0.25 × variabilidad.
- **Dirección**: cambios más lentos (τ ≈ 30 min), con σ = 30° × variabilidad (el ángulo es continuo, no solo 8 octantes).
- El control **Variabilidad del viento** (0–100 %) ajusta cuánto oscila; con **0 %** el viento es constante, igual que en la v1.
  Con 60 %, un viento de 40 km/h está entre ~30 y ~50 km/h el 90 % del tiempo; el panel muestra ese rango.
- La brújula del canvas y la tarjeta *Viento Actual* muestran el viento **instantáneo**; en el panel queda el viento medio.
- Al **cargar el clima real**, la variabilidad se calcula con las ráfagas reportadas (`wind_gusts_10m`).
- El **plan de acción** advierte si en ráfagas la llama cambia de táctica, y la **evaluación Monte Carlo** usa una
  historia de viento distinta en cada simulación.

## 🌲 Más vegetación y 🏙️ modo urbano

**Vegetación.** Además de los estados del combustible (seca, viva, muerta, húmeda) hay 5 tipos —pastizal, matorral,
bosque de pino, latifoliado y cultivo— y 4 tipos de zona urbana y no inflamables: vivienda, edificio, calle y agua.
Cada tipo tiene su inflamabilidad (`VEG`, en `engine.js`), cuántos ciclos arde (el pasto 2, el pino 5, un edificio 8)
y sus parámetros de combustible para el tiempo real y la longitud de llama (`FUEL`, en `fireBehavior.js`).
Las calles y el agua no arden nunca. **Los valores de los tipos nuevos son supuestos educativos**: ajústalos con datos
de campo si los tienes.

**Modo urbano** (casilla en el panel de vegetación): agrega dos mecanismos que en un incendio urbano o de interfaz
urbano-forestal importan más que la vecindad inmediata:

- **Radiación entre fachadas**: una estructura en llamas puede encender otra al otro lado de una calle de 1 celda
  (no cruza 2 celdas). Solo con celdas de 20 m o menos.
- **Pavesas**: brasas que el viento lanza por delante del frente (distancia media ≈ 3 m por km/h: ~120 m con 40 km/h),
  que pueden encender combustible lejano. Solo con celdas de 100 m o menos.

El botón **Generar ciudad** crea una ciudad esquemática (retícula de calles, manzanas residenciales, comerciales y
parques) rodeada por un anillo de vegetación. Sin el modo urbano el motor se comporta exactamente como antes.
El plan de acción fue pensado para incendios forestales; en zona urbana es solo orientativo.

## 🗺️ Copiar la zona del mapa

En el panel **Mapa y datos reales**, el botón **Copiar zona del mapa (relieve + vegetación)** reproduce en la
cuadrícula lo que hay en el área del rectángulo naranja (primero elige el centro y la escala). Combina tres fuentes, de
menor a mayor prioridad:

1. **ESA WorldCover 2021** (10 m, Sentinel-1 y 2; precisión global validada de 76.7 %): decide si cada celda es
   bosque, matorral, pastizal, cultivo, zona construida, suelo desnudo, agua o humedal, leyendo los colores oficiales
   de su leyenda.
2. **Imagen satelital (Esri)**: si la vegetación *se ve* seca (amarillenta) o muerta (marrón oscuro), la celda pasa
   a *vegetación seca* o *muerta*. Se puede desactivar. Depende de la fecha y época de la imagen y de las sombras.
3. **OpenStreetMap** (Overpass): edificios individuales (vivienda o edificio de concreto, por tipo, pisos y área),
   calles y agua. Solo con celdas de 10 m o menos y áreas de hasta 3 km. Manda sobre las otras dos fuentes.

Además descarga el relieve real. El bosque no se puede distinguir por especie desde un mapa, así que **tú eliges**
si es pino, latifoliado o mixto.

**Si una fuente falla, el resultado se degrada y te dice qué faltó:** sin WorldCover se clasifica por color de la imagen
(menos fiable); sin imagen no se detecta la sequedad; sin OpenStreetMap la zona construida queda como viviendas, sin
calles; si ninguna responde no se modifica nada. **Reiniciar** restaura la zona copiada (también la ciudad generada);
cambiar el área la descarta con un aviso.

**Limitaciones:**
- WorldCover es una clasificación automática: tiene errores (el 76.7 % es el promedio mundial, no el de tu zona).
- Dónde hay edificios y calles depende de lo que alguien haya mapeado en OpenStreetMap.
- Una zona construida sin edificios mapeados queda como viviendas continuas, sin calles.
- No se pudo confirmar que el navegador pueda leer estos servicios directamente (CORS). Si alguno se bloquea, el panel
  lo indica; entonces despliega `proxy/mapdata-proxy.worker.js` (Cloudflare Workers, sin probar contra los servicios
  reales) y pega su URL en *Avanzado*.
- Es una aproximación educativa: revísala y retócala con *Plantar* si hace falta.

## 🧪 Pruebas

```bash
npm test
```

Incluye una prueba de regresión que compara el motor con la lógica original de la v1, la estadística del viento
variable, la física del modo urbano (calles, pavesas), la copia de zonas reales (clasificación, OpenStreetMap y cada modo de falla), pruebas de las fórmulas, del plan de acción (cortafuego hermético en las 8 direcciones del viento) y una
prueba de integración de la interfaz.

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
│   │   ├── simulation.js     # interfaz del simulador (DOM, canvas, controles)
│   │   ├── engine.js         # núcleo del modelo: autómata celular + Monte Carlo
│   │   ├── fireBehavior.js   # propagación (km/h), longitud de llama y tiempo real
│   │   ├── wind.js           # viento variable: ráfagas y cambios de dirección
│   │   ├── landcover.js      # clasificación de WorldCover e imagen satelital
│   │   ├── osm.js            # edificios, calles y agua de OpenStreetMap
│   │   ├── zoneCopy.js       # combina las fuentes para copiar una zona real
│   │   ├── browserLoaders.js # descarga de imágenes y JSON en el navegador
│   │   ├── urban.js          # generador de ciudades (calles, viviendas, edificios)
│   │   ├── geo.js            # utilidades geográficas
│   │   ├── actionPlan.js     # plan de acción para brigadas y evaluación Monte Carlo
│   │   ├── realData.js       # clima, pronóstico y relieve reales (Open-Meteo)
│   │   └── map.js            # mapa satelital (Leaflet)
│   │
│   └── styles/
│
├── proxy/                    # proxy opcional para los datos del mapa (Cloudflare Worker)
├── tests/                    # pruebas (npm test)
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

El núcleo del modelo se encuentra en `src/scripts/engine.js` y la interfaz en:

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
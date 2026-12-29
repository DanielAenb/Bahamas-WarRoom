# Radar de botín · Bahamas WarRoom

Módulo independiente de la suite, accesible desde el selector de herramientas de WarRoom, ClassRoom y Donation Tracker. La apariencia usa bandera/colores Bahamas y Shadow DOM para no alterar las páginas existentes.

## Datos reales
- `gameConfig.getGameConfig`: categorías y rarezas del juego (común, verde, azul, morado, dorado, mítico).
- `region.getRegionsObject`: nombre y ciudad de cada región.
- `battle.getBattles`: batallas activas y ronda actual.
- `battleRanking.getRanking`, merged/users/damage, por batalla y por ronda: solo premios que el servidor ya devuelve en `lootItem`. No se simula la generación de premios.
- Umbral de daño: valor entero del jugador que ocupa ese puesto + 1. Es el daño total estimado para superarlo desde cero. Si ya has hecho daño, resta tu daño actual del umbral cuando corresponda. Las posiciones pueden variar antes del final.
- Filtros de rareza, pieza, región/ciudad, ronda/batalla, orden y presupuesto (por oportunidad, no una suma); los puestos equivalentes se agrupan por defecto, con opción de ver todos.
- El final mostrado como aproximado se infiere del reloj de ticks y la progresión de puntos observada, suponiendo que el ritmo del líder continúa. Si no hay datos suficientes se muestra “Sin hora”. Una estimación vencida no retira automáticamente la oportunidad.
- La API pública `itemTrading.getPrices` se consulta una vez por escaneo y solo se acepta un valor numérico de código exacto. La comprobación actual no incluye equipos; `tradingOrder.getTopOrders` para chest4 devolvió listas vacías. El módulo no inventa precios. Puedes configurar valores de referencia por rareza o pieza (local al navegador); G/1M = referencia / daño × 1.000.000. Los valores manuales no son precios de mercado en vivo. Se muestra claramente «Sin precio» cuando no existe dato y se dispone del botón por pieza para introducir la referencia. El endpoint de transacciones filtrado por equipo exige token (401 sin credencial); no estimamos precios ni usamos fuentes de terceros.
- `lootItem.skills` contiene las estadísticas reales de cada pieza; `gameConfig.items[code].dynamicStats` da los rangos. El % del rango es (valor - mínimo)/(máximo - mínimo) × 100; si no hay valor/rango válido no se calcula. Se muestra por estadística y no representa probabilidad ni calificación oficial del objeto.
- Sprites: ruta pública usada por el juego `https://media.warera.io/images/itemsv2/{iconImg o código}.webp?v=4` (cuando iconImg ya incluye extensión se conserva). Banderas mediante `country.getAllCountries` e ID de país defensor de la batalla, ruta oficial `https://media.warera.io/images/flags/{code}.svg?v=20`. No se asume país a partir del nombre de región. Si falla una imagen se mantiene icono genérico.

## Uso de API y seguridad
- Solo GET de lectura a api2.warera.io/trpc; aprovecha la clave opcional que ya configura WarRoom si existe, enviada únicamente a WarEra. No se registra, exporta ni copia.
- Caché local de objetivos públicos 120 segundos y de configuración de juego 1 hora en memoria. Refresco manual. Se limita el escaneo a 40 batallas, 100 procedimientos, 5 páginas por ranking y lotes de 6, con máximo oficial de 100 resultados por página. Si hay más premios por leer, errores o 429 se indica cobertura parcial. No se afirma que el escaneo parcial sea exhaustivo.
- La API devuelve `lootItem` para puestos premiados. Se pagina mientras la última entrada de la página tiene premio; no se adivinan premios no expuestos.
- No se modifican Workers, D1, Discord, datos de jugadores o permisos de terceros. No se envían ataques ni compras.
- Prueba lógica: `node loot-test.cjs`.
- Prueba de navegador: abrir index.html, abrir menú Bahamas, seleccionar Radar de botín y verificar que se reciben objetivos reales; cambiar filtros y presupuesto; verificar retorno WarRoom y página sin datos cuando falla API.

## Archivos
- loot.html, loot-page.css, loot-page.js: nueva vista y preferencias.
- bahamas-loot.js: interfaz reutilizable.
- warera-loot-api.js: fuente de datos y estimación.
- loot-test.cjs: pruebas aisladas de cálculo, paginación, caché y fallo API.
- suite-menu.js, suite.css y versiones de assets en index.html, classroom.html y donations.html: integración de navegación. No se cambia lógica de las herramientas existentes.

## Leaderboard semanal de botín
La segunda pestaña de Radar (`loot.html?view=leaderboard`) utiliza exclusivamente pools de daño cerrados. Se exige `isActive: false`, `endedAt` dentro de la semana UTC (lunes a lunes) y `badgesProcessed: true` tanto en batalla como en ronda. Se omiten rondas activas, incluso de batallas que siguen en curso. Las entradas de `battleRanking.getRanking` se deduplican por el `_id` de la pieza. Validación independiente: un jugador de una batalla terminada tenía exactamente el mismo objeto de batalla y objetos de sus rondas en `battleLootSummary.getByBattleAndUser` que en los rankings cerrados. No se contabilizan las cajas, sus aperturas, compras ni otros orígenes.

Orden por rareza de forma lexicográfica (míticas, doradas, moradas, etc.), cantidad total, o suma de referencias manuales de oro. Los precios desconocidos no equivalen a cero; se indica la cantidad que dispone de referencia. La mejor pieza se elige por rareza y, si existe referencia, su valor. Bahamas se define por las dos unidades existentes de WarRoom (roster verificado mediante API); Global significa todos los jugadores de la muestra leída, no todos los jugadores del juego. No hay nombres ni valores inventados; los IDs no resueltos se distinguen del nick y se permiten cargar nombres visibles.

El escaneo se inicia manualmente, avanza por páginas con un techo de 80 procedimientos por ejecución (máximo 6 por lote, pausa entre lotes), 2 minutos entre escaneos y sin solaparlo con el Radar. La cobertura se indica con el número de pools descubiertos/completos y rondas pendientes. El listado de batallas está ordenado por creación y se revisa hasta una semana antes del inicio de la semana, por lo que no se afirma exhaustividad del historial. La clasificación y sus cursores se conservan en memoria mientras permanezca la pestaña abierta; se puede ampliar con el botón y el ranking se reconstruye al cambiar la semana. La API de transacciones sin clave devuelve 401; el leaderboard no depende de ese endpoint.

Prueba lógica: `node loot-leaderboard-test.cjs` (datos ficticios explícitos y separados de producción). Archivos nuevos `warera-loot-leaderboard.js`, `loot-leaderboard-ui.js`, `loot-leaderboard.css`; solo integración de la página de Radar existente.

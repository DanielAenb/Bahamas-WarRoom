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
- La API pública `itemTrading.getPrices` no incluye equipos; `tradingOrder.getTopOrders` para chest4 devolvió listas vacías. El módulo no inventa precios. Puedes configurar valores de referencia por rareza o pieza (local al navegador); G/1M = referencia / daño × 1.000.000. Los valores manuales no son precios de mercado en vivo.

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

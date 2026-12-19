# Breskitchen Server — cambios de integridad de inventario

## Alcance

Esta entrega aplica una primera implementación de las correcciones acordadas sobre la copia del backend recibida. No se conectó a MongoDB, no se ejecutaron migraciones, no se modificó producción y no se hizo deploy.

## Cambios implementados

### Servicio de stock

- La adquisición del primer saldo dejó de utilizar un `upsert` que podía sobrescribir el propietario del lock. Ahora crea el saldo con lock y token de intento; ante colisión, relee y compite mediante CAS.
- Se agregó `processingAttemptId` como token de fencing. La aplicación y liberación del saldo verifican operación e intento; un proceso antiguo no puede liberar el lock adquirido por un intento posterior.
- Una segunda ejecución con el mismo `operationId` no puede apropiarse de un lock todavía vigente.
- Los estados de `StockAdjustment` se actualizan con comparación del estado anterior y no se degradan automáticamente desde estados terminales.
- Las operaciones confirmadas se verifican antes de validar que el ingrediente siga activo.
- La verificación histórica comprueba continuidad de versiones y cantidades entre movimientos confirmados posteriores; no acepta como válido cualquier saldo con una versión mayor.
- Antes de confirmar un movimiento `BALANCE_APPLIED`, se vuelve a comprobar el saldo, la versión, la unidad y el propietario del lock.
- Los conflictos entre ajuste y movimiento ya no degradan automáticamente el ajuste a `FAILED`; quedan como conflicto para revisión.
- Se corrigió la normalización de `itemType` para seleccionar el ID según el valor ya normalizado.
- Se reforzó la serialización canónica del hash de payload.
- Se verifica nuevamente que un ajuste inicial no se aplique si otro movimiento o saldo ya existe, incluso cuando dos solicitudes iniciales compiten.

### Modelos y protecciones

- `StockBalance` ahora incluye `processingAttemptId`, validaciones de referencias y cantidades/versiones finitas.
- Las modificaciones de cantidad/versión de `StockBalance` requieren CAS por `_id`, `version` y lock; las modificaciones masivas y los reemplazos quedan bloqueados.
- `StockMovement` requiere snapshots completos, valida la aritmética y solo permite crear movimientos nuevos en `PENDING`.
- Los campos históricos de movimientos y ajustes quedan protegidos frente a modificaciones por los métodos de escritura cubiertos por middleware.
- Los estados terminales de movimientos y ajustes no admiten transiciones posteriores.
- Los registros de `Production` quedan protegidos contra modificación y eliminación mediante el modelo.

### Producción

- Las lecturas de productos, mapeos, recetas, versiones e ingredientes de `buildPlan()` ahora usan la sesión transaccional al confirmar producción.
- La actualización de saldos exige lock libre, versión y cantidad esperadas; si otro flujo tiene un lock, la transacción de producción falla y revierte todos sus cambios.
- La creación de un saldo nuevo y su actualización se realizan en pasos separados dentro de la transacción, evitando el `upsert` que podía saltarse el control del lock.
- Los movimientos de producción guardan `balanceVersion` como la versión anterior a aplicar el movimiento.
- Los movimientos de producción recorren `PENDING -> BALANCE_APPLIED -> CONFIRMED` dentro de la misma transacción.
- Los movimientos registran un hash asociado al payload de producción y sus propios datos.
- Se agregó `payloadHash` a `Production`. Reutilizar un `operationId` con otro payload produce conflicto; si una producción histórica no tiene hash, la repetición se rechaza para no afirmar una idempotencia que no se puede verificar.
- Las unidades de ingredientes de producción admiten `kg` y `l`, además de `g`, `ml` y `unidad`.
- La unidad del stock de producto se toma de `Cake.yieldUnit` (con `unidad` como fallback), para mantener coherencia con los ajustes manuales.

### Ingredientes y productos

- Cambiar la unidad de un ingrediente queda bloqueado si tiene saldo, movimientos, ajustes o referencias en recetas/mapeos. No se convierten cantidades silenciosamente.
- Se eliminó la actualización masiva de `Cake.ingredients.quantityUnit` al cambiar la unidad del ingrediente; esa operación alteraba la interpretación de recetas sin convertir cantidades.
- El borrado de ingredientes queda bloqueado si existe historial de inventario.
- El cambio de `Cake.yieldUnit` queda bloqueado si el producto tiene historial de inventario.
- El borrado de un `Cake` queda bloqueado si tiene saldo/movimientos/ajustes o contraparte en el catálogo.

### Tests

- Se actualizaron fixtures de integración para representar locks vencidos con token de intento.
- Se actualizó el test unitario del lock para reflejar que una segunda ejecución no puede apropiarse de un lock activo del mismo `operationId`.
- Se agregó una prueba de normalización de `itemType` con espacios.

## Verificación realizada

- Se ejecutó `node --check` sobre todos los archivos JavaScript incluidos: **sin errores de sintaxis**.
- No se ejecutaron tests unitarios ni de integración.
- No se conectó a ninguna base de datos.
- No se ejecutaron migraciones ni operaciones de escritura sobre datos existentes.

## Advertencias antes de desplegar

1. **No desplegar directamente sobre producción sin validar primero los datos históricos.** Las versiones de movimientos de producción creados por el código anterior se guardaban con la versión posterior, mientras que el contrato corregido usa la versión anterior. La nueva verificación de continuidad puede identificar esos movimientos históricos como inconsistentes. No se corrigieron automáticamente porque hace falta auditar cada secuencia real.
2. Las producciones históricas no tienen `payloadHash`. Si se repite una solicitud con su `operationId` histórico, el servicio devolverá `IDEMPOTENCY_LEGACY_UNVERIFIABLE` en lugar de asumir que el contenido coincide.
3. `processingAttemptId` es un campo aditivo. Los locks antiguos sin token solo podrán ser retomados cuando se consideren vencidos; el nuevo intento establecerá su token.
4. La protección de modelos cubre las rutas Mongoose utilizadas por el backend. Escrituras directas mediante `Model.collection`, consola MongoDB o herramientas externas pueden saltarse middleware; deben restringirse los permisos y las escrituras administrativas.
5. Antes del deploy deben ejecutarse los tests unitarios e integración en `breskitchen_test`, revisar especialmente las pruebas de recuperación y agregar pruebas de concurrencia para producción vs. ajuste manual.
6. No se generó un script para reescribir movimientos históricos. Cualquier migración de versiones requiere primero un informe de consistencia y backup verificado.

## Archivos modificados

- `services/stock.service.v2.js`
- `services/production.service.js`
- `models/stockBalance.js`
- `models/stockMovement.js`
- `models/stockAdjustment.js`
- `models/production.js`
- `controllers/production.controller.js`
- `controllers/ingredient.controller.js`
- `controllers/cake.controller.js`
- `test/stock.test.js`
- `test/stock.integration.test.js`

No se agregaron dependencias.

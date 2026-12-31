# BOT EMS

Un único bot de Discord que reúne los tres proyectos originales:

- Cumpleaños: registro por mensaje y `/cumple`, consulta, borrado y felicitación automática.
- Postulaciones EMS: admisión escrita, instrucción aprobada o suspensa, anuncios y gestión de roles.
- Salidas de facción: ante un mensaje con menciones permite elegir descenso o expulsión; las expulsiones pueden ser por horas o por conducta, con blacklist configurable. Las expulsiones por conducta añaden su rol específico y una blacklist añade el suyo.
- Inactividades: panel interactivo, roles automáticos, vencimientos y consulta de solicitudes vigentes.
- H-50: panel de entrada y salida para asignar o retirar automáticamente el rol H-50.
- Cuestionario EMS: formulario obligatorio por pasos y publicación de la plantilla completa.
- Renuncias: comando `!renuncia @usuario` con motivo y blacklist guiados.

## Puesta en marcha

Requiere Node.js 20 o superior.

1. Copia `.env.example` como `.env` y completa `DISCORD_TOKEN` y `DISCORD_CLIENT_ID`.
2. Activa **Server Members Intent** y **Message Content Intent** en Discord Developer Portal.
3. Instala dependencias con `npm install`.
4. Registra todos los comandos una vez con `npm run deploy`.
5. Inicia BOT EMS con `npm start`.

Solo se utiliza una aplicación y un token de Discord. Al desplegar este proyecto, detén los tres bots antiguos para evitar respuestas duplicadas.

## Datos existentes

Los archivos persistentes mantienen los nombres originales:

- `data/birthdays.json`
- `data/postulations.json`

Si quieres conservar los datos anteriores, copia esos archivos dentro del directorio indicado por `DATA_DIR`. En Railway, monta un volumen y configura `DATA_DIR=/data` o deja que Railway aporte `RAILWAY_VOLUME_MOUNT_PATH`.

## Añadir funciones

Cada función vive en `src/features/<nombre>/index.js` y exporta:

```js
module.exports = {
  name: "mi función",
  commands: [],
  register(client, config) {
    // Registra aquí eventos, tareas programadas y comandos.
  }
};
```

Después importa el módulo en `src/index.js`. Si incluye comandos, añádelo también en `src/commands.js` y ejecuta de nuevo `npm run deploy`.

## Permisos necesarios

BOT EMS necesita ver canales, enviar mensajes, añadir reacciones, leer historial, gestionar roles y gestionar apodos. El rol del bot debe estar por encima de todos los roles que deba añadir o retirar.

## H-50

Al arrancar, el bot publica o actualiza un único panel en el canal configurado con los botones **Entrada H-50** y **Salida H-50**. El primero asigna el rol H-50 y el segundo lo retira. La interacción no publica respuestas ni mueve al usuario a canales de voz.

## Cuestionario obligatorio EMS

El bot publica un panel en el canal configurado. Cada usuario responde de forma privada las siete preguntas, una por una. El mismo mensaje privado se actualiza entre preguntas para evitar crear mensajes repetidos. Al completar la última, la plantilla íntegra se publica en el canal de resultados junto con su mención, nombre de Discord e ID.

## Renuncias

Los miembros con uno de los roles autorizados pueden usar `!renuncia @usuario`. El bot solicita de forma privada el motivo y si tiene blacklist. Después elimina el apodo, conserva únicamente los roles de la lista que el usuario ya tuviera, añade el rol de salida y publica la plantilla en el canal de salidas y en el canal donde se ejecutó el comando.

## Inactividades

Al arrancar, el bot publica una sola vez el panel **SOLICITAR INACTIVIDAD** en el canal configurado. El tipo se elige en un desplegable y las fechas se seleccionan sin escribir mediante desplegables de año, mes y día: primero la fecha inicial y después la final. La fecha inicial puede ser futura; el rol se añade al llegar ese día y se retira a las 10:00 (hora de Madrid) del día posterior a la fecha final. Los sábados y domingos no se admiten nuevas solicitudes y el bot publica un aviso mencionando al usuario, salvo para miembros con el rol de consulta, que pueden realizar pruebas cualquier día.

El botón **ELIMINAR MI INACTIVIDAD** permite que cada usuario retire su propia solicitud, elimina el rol aplicado y publica un aviso en el canal de notificaciones.

Mientras una inactividad está vigente, el bot comprueba cada minuto que el usuario conserva el rol correspondiente y lo repone automáticamente si falta. Una asignación solo se marca como aplicada después de verificar el rol directamente en Discord.

Al registrar cualquier inactividad, incluida una asignación manual, el bot publica en el canal de notificaciones el tipo, la fecha de inicio, la fecha final y una mención al usuario. En las parciales indefinidas muestra «indefinida» como fecha final.

El botón **AÑADIR INACTIVIDAD MANUAL** solo puede utilizarlo el rol de consulta configurado. Permite indicar el ID de Discord del usuario, nombre IC, razón, tipo y fechas. Estas asignaciones se registran y vencen igual que las solicitudes normales, pero no tienen el límite de un mes para la inactividad total, por lo que pueden abarcar tres meses o más.

El botón **ELIMINAR INACTIVIDAD DE USUARIO** está restringido al mismo rol administrativo. Solicita el ID de Discord, retira el rol de inactividad, elimina el registro y publica el aviso habitual de finalización mencionando al usuario.

- `Total`: duración máxima de un mes natural.
- `Parcial`: aplica el rol parcial durante todo el intervalo.
- `Parcial indefinida`: después de elegir la fecha de inicio, permite dejar la solicitud sin fecha final hasta que el usuario la retire manualmente.
- `/inactividades`: lista privada para miembros con el rol de consulta configurado.

El listado muestra primero las inactividades totales ordenadas por la fecha final más próxima, después las parciales con el mismo criterio y, al final, las parciales indefinidas.

Cada usuario puede mantener simultáneamente una inactividad total y otra parcial. Ambas se guardan como registros independientes, aparecen en el resumen y conservan sus respectivos roles hasta que finalicen o se retiren.

Los registros se guardan en `data/inactivities.json` o en el volumen persistente indicado por `DATA_DIR`.

## Comprobaciones

```bash
npm run check
```

Nunca subas `.env` ni el token a GitHub.

## Fichaje OpenTimeClock desde Discord

El módulo `otc` publica un panel con **ENTRADA** (verde) y **SALIDA** (rojo) en el canal `1568448649833480360`. Utiliza la compañía **EMS-LANARANJARP**, ID `136217`, producto T1. El mensaje se reutiliza al reiniciar mediante `otc-panel.json`, en el mismo volumen de datos del bot.

La primera pulsación abre un formulario privado para vincular OTC. Tras validar la contraseña, guarda únicamente la credencial de autenticación que utiliza T1, cifrada con AES-256-GCM; las siguientes entradas y salidas funcionan con un clic. Si cambia la contraseña, la respuesta privada permite actualizarla. El panel incluye RESTAR HORAS para solicitar una corrección. El usuario es siempre el ID de Discord de quien pulsa: no se permite fichar por otra persona. Cada formulario caduca en cinco minutos y es de un solo uso. Las confirmaciones y los errores de fichaje son privados.

La clave aleatoria y las credenciales cifradas se guardan en `otc-private/`, dentro de `DATA_DIR`, con permisos restringidos. Para conservar la vinculación al desplegar de nuevo, ese directorio debe estar en el volumen persistente de Railway, igual que los demás datos del bot. La clave no se sube a GitHub ni se imprime; debe conservarse junto al volumen. Si falta o los datos están alterados, el bot falla sin regenerarla silenciosamente. No se registra la contraseña ni la credencial en texto plano.

La integración utiliza las solicitudes del cliente web T1, no una API pública de escritura con estabilidad garantizada. Comprueba contraseña, compañía, estado de entrada/salida y requisitos adicionales antes de enviar el fichaje. Ante requisitos de cámara, ubicación, trabajos o turnos adicionales, remite al usuario a la web. No reintenta escrituras de resultado incierto y no inventa ubicación, IP ni dispositivo. Solo confirma el resultado `SUCCESS` de OTC.

### Altas y archivo de empleados en OTC

El bot usa los formularios web de T1 con Chromium. El Dockerfile instala el navegador. Para ejecutar las pruebas locales con `npm run test:otc`, instala Chromium en `/usr/bin/chromium` o proporciona la ruta en `CHROMIUM_PATH`. Las pruebas usan datos ficticios y una réplica local de los formularios.

Para activar las altas y el archivo, configura `OTC_ADMIN_USERNAME` y `OTC_ADMIN_PASSWORD` como secretos de Railway. Usa una cuenta autorizada con rol Admin y acceso a Setting → Users en EMS-LANARANJARP (136217). Sin esas dos variables el bot avisa de que la operación necesita atención. No vuelca ni reintenta altas antiguas. Usa una sola instancia y un volumen persistente. Comprueba el flujo con una cuenta de prueba autorizada después del despliegue y cuando cambie la web de OTC.

#### Alta por instrucción

1. Un instructor autorizado usa `!instruccion @persona` y el aspirante rellena su nombre IC. Al completar la aprobación, el bot lee su propia plantilla de `1129103823496020029` (variable `INSTRUCTION_TEMPLATE_CHANNEL_ID`). Ignora mensajes copiados, mensajes antiguos y plantillas cuyo ID difiere del aspirante.
2. El bot comprueba las cuentas activas y archivadas por Username. Crea un Employee en **Enfermero/a Aprendiz** con el nombre IC y el ID de Discord como usuario. Si el usuario ya existe, conserva la cuenta. Un reingreso requiere revisión manual.
3. Tras verificar el alta y el acceso, envía al empleado un MD con la empresa, el usuario y una contraseña aleatoria con el formato `ems` y cuatro cifras. Conviene cambiarla al primer acceso. La cola de Google Sheets conserva la contraseña inicial cifrada solo mientras el alta esté pendiente.
4. El bot marca la plantilla con ✅ si confirmó el alta, ℹ️ si la cuenta ya estaba activa y ⚠️ si hace falta intervenir. Si falló la entrega privada, muestra ✅ y ⚠️. Si el MD falla, comprueba que la persona siga en EMS antes de entregarle el acceso por privado.
5. El registro de altas llega a `1586462175713558608` e incluye al instructor y el estado del MD. Para una cuenta nueva verificada, muestra la contraseña inicial bajo un spoiler, incluso si falla el MD. El bot comprueba que ni `@everyone` ni el rol general EMS puedan ver el canal de texto. Si no puede verificarlo, omite la contraseña. Cualquier persona con acceso al historial puede revelar el spoiler, así que reserva el canal a los responsables de altas. El bot necesita leer el historial y añadir reacciones en el canal de plantillas, además de enviar mensajes e insertar enlaces en el registro.

El archivo de estados `otc-hires.json` evita procesar dos veces el mismo mensaje. Si una operación queda pendiente por una interrupción, revisa Users en OTC antes de repetirla.

#### Bajas

Cuando un miembro con el rol EMS sale de Discord, se completa su expulsión de la facción o finaliza `!renuncia`, el bot busca su Username exacto. Solo archiva cuentas Employee. Conserva el historial en OTC y retira el acceso de fichaje guardado en el bot tras confirmar el archivo. Los descensos no generan bajas. Mantén restringido el canal de expulsiones a los responsables de esa gestión.

El aviso de empleado archivado incluye el nombre IC, el UID confirmado por OTC cuando está disponible y el responsable de la operación. Las salidas del servidor se identifican como automáticas. Los avisos de archivo confirmado y baja pendiente llegan al canal de altas y bajas OTC `1586462175713558608` y se registran en `otc-departures.json`. Si falta acceso administrativo, el token opcional `OTC_DEVELOPER_TOKEN` permite contrastar la cuenta con el [informe T1](https://www.opentimeclock.com/docs/APIforProductT1.html). Si la respuesta es incierta, comprueba el estado en Setting → Users.

### Sincronización de altas y bajas con Google Sheets 2027

1. Crea un proyecto en Google Cloud y activa las API Google Sheets y Google Drive. Crea una cuenta de servicio sin roles generales del proyecto. Comparte únicamente la hoja privada de 2027 con su correo como Editor. Usa cuentas individuales de confianza, ya que el registro contiene claves.
2. En Railway, servicio bot-ems, configura EMS_SPREADSHEET_ID con el identificador de la hoja nativa. Guarda el contenido JSON completo de la clave de la cuenta en GOOGLE_SERVICE_ACCOUNT_JSON, o usa GOOGLE_SERVICE_ACCOUNT_EMAIL y GOOGLE_PRIVATE_KEY. Mantén estos valores y los del administrador OTC en secretos de Railway. No los incluyas en el repositorio ni en capturas.
3. Tras desplegar comprueba el mensaje de acceso de edición en los registros. El arranque revisa los permisos y la plantilla sin crear usuarios. La sincronización rechaza documentos con acceso público, de dominio o por grupos.
4. La creación verificada por OTC añade una ficha por Discord ID en Personal Totales y la selección del empleado en el mes de la semana de alta. Los resúmenes de los meses posteriores, Personal y Registro OTC se calculan solos. La contraseña inicial aparece en el registro privado. Los cambios posteriores de contraseña en OTC no se importan.
5. Una salida confirmada en Discord registra la fecha de baja de Madrid, retira la clave de la celda y oculta la fila de la ficha y las entradas del mes y posteriores. Personal mantiene visibles las fechas de alta y baja. Las fórmulas excluyen a la persona de los listados activos. Se conservan las horas anteriores, las revisiones del documento y los registros de Discord. El archivo de OTC se confirma por separado.
6. Si falla Google, se reintenta la última operación por ID cada minuto y al reiniciar. La cola cifrada necesita el volumen persistente y una sola instancia. Si se agotan las 90 fichas, se detectan duplicados o cambia la estructura, revisa la plantilla antes de continuar. El bot ordena por nombre las fichas activas de Personal Totales y las filas mensuales al dar un alta y en cada actualización. Evita reordenarlas a mano mientras sincroniza. La integración usa el libro de 2027 y sus doce hojas mensuales.

### Avisos de servicio

El canal `1588059121322565673` recibe las entradas y salidas de servicio y el resumen semanal. Los avisos del panel se generan al confirmar OTC la operación. Los fichajes externos del personal activo se comprueban al actualizar la hoja, normalmente cada 30 minutos. Se omite el historial anterior a la activación del registro. Se conservan las referencias de los dos últimos días para conciliar los recibos del panel con las tarjetas de OTC y se reintentan los avisos pendientes cada minuto. El registro no incluye contraseñas ni notas de los turnos.

Los registros llevan el pie «Doctor Salidorro anda trabajando (DD/MM/AAAA HH:mm)» en hora de Madrid. Las guías y paneles fijos conservan su propio formato.

### Horas, ascensos y top semanal de 2027

El bot usa la misma cuenta administradora para consultar Users y List View en modo lectura al arrancar y cada 30 minutos. Si falla, lo vuelve a intentar tras cinco minutos. Procesa la semana actual, las dos anteriores y cualquier semana pendiente desde el último ciclo. El calendario usa el mes del domingo de cada semana, del 28/12/2026 al 26/12/2027. En el libro de 2026, 28/12 era la fecha de cierre de la semana del 21 al 27 de diciembre. La columna M de Personal Totales conserva ese dato histórico, ya incluido en F. Enero suma íntegramente los turnos desde las 00:00 del lunes 28/12/2026.

Solo se enlazan nombres de usuario OTC que coincidan exactamente con un ID de Discord activo. Los turnos cerrados se reparten por lunes a medianoche de Madrid, se suman por persona y se redondean al minuto. No se incluyen ajustes sueltos ni ausencias como horas trabajadas. Un turno abierto no cuenta hasta el cierre. Los registros ambiguos, repetidos con datos distintos o solapados requieren revisión. Los recuentos en Railway aparecen bajo «Horas EMS».

Las duraciones automáticas llevan una fórmula marcada OTC. Al sustituirla por un valor propio, prevalece la edición manual. Para volver al cálculo automático, vacía esa celda durante la ventana de sincronización. Una semana cerrada sin turnos se registra como cero. Las pruebas, los avisos y la inactividad parcial se mantienen manuales. El bot consulta el rol de inactividad total de Discord y marca «Inact. total» en la semana en curso si la incidencia está vacía. La marca se conserva esa semana y se cuentan todas las horas trabajadas. En Rango nuevo se calcula el rango más alto permitido por las horas y las pruebas de Aprendiz y Especialidad, sin descender automáticamente. Se puede seleccionar un rango manualmente. El resultado solo afecta a la hoja. En el resumen de cada mes, desde la fila 98, se muestran totales, ascensos y los tres primeros puestos desde 20 horas, con empates. El ascenso se marca en verde y el top en morado. Al encadenar cinco semanas cerradas con cero horas, el resumen muestra «Expulsión» en rojo para revisión manual. La cuenta continúa entre meses y se interrumpe con horas, semanas cerradas sin datos o inactividad autorizada. El aviso por sí solo nunca provoca una baja.

Los lunes a las 00:00 de Madrid el bot cierra la semana anterior en el canal de resumen semanal `1588059121322565673`. El bot comprueba al arrancar que puede ver el canal, enviar mensajes e insertar enlaces. Cuenta las horas de lunes a domingo y los días distintos en los que se inició un turno. Separa a quienes ficharon, por tiempo trabajado, de quienes no ficharon, por orden alfabético. Incluye las inactividades, las revisiones de continuidad, el número de entradas y el total semanal. El primer informe es el del 28/12/2026 al 03/01/2027. Se guarda la referencia a los mensajes para editar el mismo informe cuando se cierre un turno pendiente o se corrija un fichaje de la semana anterior. Los recibos de Discord y los ajustes manuales del Excel no se suman a las horas de OTC.

### Solicitudes de resta en Discord

El empleado pulsa **RESTAR HORAS**, elige un fichaje propio y cerrado de esta semana e indica horas, minutos y motivo. El bot valida la cuenta vinculada y busca sus turnos cerrados en List View de OTC. Si la web no responde, intenta recuperar el informe T1 o los recibos del bot y marca esas solicitudes para revisión manual. El formulario caduca en cinco minutos.

El bot publica la solicitud, incluido el motivo, en el canal `1129103832346017842`. El formulario avisa al empleado de que el motivo será visible. Todos los lectores ven los botones **Aceptar** y **Denegar**, pero solo el rol `1135516317097660538` puede usarlos. Si falta el rol, el bot responde en privado sin modificar la solicitud.

El bot comprueba el rol y el canal al tramitar cada solicitud e impide que alguien decida sobre su propia resta. Las decisiones se guardan por servidor en `DATA_DIR/otc-private/`. El registro conserva el responsable y la fecha. Usa una sola instancia del bot por volumen.

**Aceptar** en una solicitud automática adelanta la salida del fichaje elegido. El bot coteja el ID de Discord, el UID de OTC, el identificador del fichaje, la entrada y la salida original. Guarda una vez y vuelve a leer el turno. Solo muestra **Aplicada y verificada en OTC** si la salida coincide. Para editar necesita la cuenta administradora y el formulario de T1 configurado en hora de Madrid, 24 horas y fechas DD/MM/AAAA.

Una solicitud anterior al despliegue o con horarios que el formulario no puede representar se gestiona manualmente. Si el turno ha cambiado, el proceso se interrumpe o la escritura es incierta, verifica el resultado en List View antes de actuar. Nunca repitas la resta si la salida ya coincide. Usa **Ya lo apliqué en OTC** para confirmar el resultado comprobado o **Cerrar sin aplicar** si no procede. **Denegar** cierra la solicitud sin modificar el turno. El bot intenta informar al empleado por privado de cada cambio de estado.

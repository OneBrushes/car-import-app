// Plantilla inicial de la «Revisión del coche» (checklist de inspección en el concesionario).
// Es la única fuente: de aquí sale el SQL que la carga en la base de datos (scripts/revision-plantilla-sql.ts)
// y el modo demo de la pantalla de revisión. Después se edita desde la app (Plantilla de revisión), no aquí.
//
// Formato: cada sección empieza por "### "; cada punto es una línea "- ". "[CLAVE]" = imprescindible (si falla, no se
// compra). Lo que va después de " — ayuda: " es el texto de ayuda del punto.

export const PLANTILLA_TEXTO = `
### Qué llevar
- [CLAVE] XTOOL D8S cargada al 100 % y cable OBD
- [CLAVE] Espesómetro (medidor de pintura) con pilas
- Linterna potente o frontal — ayuda: Bajos, pasos de rueda, motor, bajo los asientos
- Espejo telescópico o el móvil para fotos de los bajos
- Guantes, trapo o papel de cocina — ayuda: Comprobar aceite y fugas
- Imán pequeño envuelto en un trapo — ayuda: Si no se pega en una zona de chapa, hay masilla
- Cartón o esterilla para tumbarte en el suelo y mirar los bajos
- Ropa vieja o mono
- Termómetro de cocina (opcional) — ayuda: Para medir el frío del aire acondicionado en la rejilla
- Power bank y cable del móvil
- [CLAVE] DNI y forma de pago preparada (transferencia ya dada de alta)
- Contrato de compraventa bilingüe impreso por si el concesionario no lo da
- Chaleco reflectante y triángulos para el viaje de vuelta

### Antes de ir (por teléfono o email)
- Confirmar que el coche sigue disponible y el precio final
- Pedir fotos del libro de mantenimiento y de las facturas
- [CLAVE] Preguntar si tiene COC (certificado de conformidad) o si lo pueden conseguir — ayuda: Lo necesitas para matricular en España
- [CLAVE] Preguntar si tiene accidentes, pintura o reparaciones (pedirlo por escrito)
- Pedir que NO arranquen el coche antes de que llegues — ayuda: Para comprobarlo en frío
- Consultar el VIN en un informe de historial (carVertical o similar) — ayuda: Km registrados y daños
- [CLAVE] Preguntar por placas de exportación o de traslado y seguro
- Preguntar por neumáticos de invierno (diciembre) — ayuda: En Alemania son obligatorios con nieve o hielo

### Papeles e historial
- [CLAVE] Zulassungsbescheinigung Teil I y Teil II originales; el titular coincide con el vendedor
- [CLAVE] El VIN de los papeles es el mismo que el del coche — ayuda: Parabrisas, pilar de la puerta y chasis
- Libro de mantenimiento (Scheckheft) o impresión del historial digital de VW — ayuda: Un concesionario VW puede imprimirlo con el VIN
- [CLAVE] Los km de facturas e informes de TÜV van subiendo en orden — ayuda: Un salto atrás = km manipulados
- Aceite del DSG cambiado cada 60.000 km aprox. — ayuda: Pedir factura; si no consta, negociarlo
- Correa de distribución y bomba de agua: cuándo se cambiaron — ayuda: Pedir factura
- Fecha de la HU/TÜV y último informe (Prüfbericht) — ayuda: Mirar los defectos anotados
- Campañas de revisión (Rückruf) pendientes — ayuda: Un concesionario VW lo consulta con el VIN
- Dos llaves que abran y arranquen; tuerca antirrobo de llantas en el coche
- Código de radio y navegación, si lo pide
- [CLAVE] Contrato (Kaufvertrag) con «unfallfrei», km y precio por escrito

### Primer vistazo (antes de tocar nada)
- Ver el coche de día o con buena luz, en suelo llano y seco — ayuda: Con lluvia o de noche no se ven defectos de pintura
- Desde unos metros, a la altura del coche: ¿está recto o cae hacia un lado? — ayuda: Muelle roto o suspensión cambiada
- Mirar cada lateral en ángulo rasante: ondulaciones o reflejos raros — ayuda: Chapa reparada
- [CLAVE] Altura de suspensión de serie (no rebajado) — ayuda: Muelles no originales = problema de ITV
- Spoiler delantero y bajos del paragolpes: roces fuertes o roturas
- Llantas y escape de serie, sin piezas tuning a la vista
- Vinilos o láminas (Folierung): preguntar qué hay debajo — ayuda: Pueden tapar golpes o pintura mala
- Parabrisas sin impactos ni grietas en el campo de visión — ayuda: No pasa la ITV

### Carrocería y espesómetro
- [CLAVE] Medir cada pieza en 3-4 puntos: capó, techo, portón, aletas, puertas, paragolpes — ayuda: De fábrica suele salir entre 90 y 180 µm aprox.
- [CLAVE] Comparar lado izquierdo con derecho: deben dar valores parecidos
- [CLAVE] >250-300 µm = repintado; >500 µm = masilla debajo — ayuda: Un repintado de un paragolpes es normal; el de varias piezas, no
- [CLAVE] Techo y pilares originales — ayuda: Pintura o masilla aquí = golpe fuerte. Descartar
- [CLAVE] Huecos entre paneles iguales a ambos lados — ayuda: Capó, puertas, portón
- Mismo tono de pintura; sin restos de pintura en gomas o plásticos — ayuda: Mirar con luz de lado
- Tornillos de bisagras de capó, puertas y aletas sin marcas de llave — ayuda: Marcas = piezas desmontadas
- [CLAVE] Interior del maletero, bajo la moqueta y hueco de la rueda: sin soldaduras ni arrugas — ayuda: Golpe trasero
- [CLAVE] Travesaño delantero y soportes de los faros sin soldaduras ni pintura nueva — ayuda: Golpe delantero
- Lunas con la misma marca y año — ayuda: Una distinta puede indicar golpe
- Faros y pilotos sin condensación, roturas ni amarilleo — ayuda: Pilotos traseros: mirar si entra agua
- Llantas sin golpes fuertes ni grietas; tapacubos y logos completos
- Piedras y picotazos en capó y frontal acordes con los km — ayuda: Frontal impecable con muchos km = repintado

### Puertas, cristales y juntas
- Las puertas abren y cierran con suavidad, sin descolgarse
- Cristales sin marco: bajan un poco al abrir y suben al cerrar — ayuda: Si no lo hacen, falla el elevalunas o su ajuste
- Todas las ventanillas suben y bajan enteras, sin ruidos
- Juntas de puertas y portón sin grietas ni despegadas
- Portón: abre con el logo o tirador, se mantiene arriba y cierra bien
- Tapa del depósito abre y cierra
- Desagües y bajos de puertas sin barro ni óxido

### Vano motor a fondo
- Capó frío al llegar: el motor no se ha calentado antes — ayuda: Si está caliente, preguntar por qué
- Vano motor limpio pero no recién lavado a presión — ayuda: Lavado reciente puede esconder fugas
- Nivel y color del aceite correctos
- [CLAVE] Tapón de aceite sin mayonesa; refrigerante limpio, sin aceite — ayuda: Mayonesa = posible junta de culata
- Refrigerante en nivel y del color correcto (rosa o lila en VW) — ayuda: Bajo nivel sin fuga visible = sospecha
- Líquido de frenos en nivel y no muy oscuro
- Sin fugas de aceite alrededor de culata, bomba de agua y turbo
- Manguitos del intercooler sin aceite abundante — ayuda: Mucho aceite = turbo gastado
- Manguitos y correa auxiliar sin grietas
- Sin olor a gasolina en el vano
- [CLAVE] Sin piezas no originales: filtro de admisión, intercooler, válvula de descarga — ayuda: Indican reprogramación
- [CLAVE] Sin cables añadidos ni cajas de potencia (tuning box)
- Batería en buen estado y sin bornes sulfatados
- Preguntar si se cambió el empujador de la bomba de alta (cam follower) — ayuda: Pieza de desgaste conocida en estos 2.0 TFSI

### Arranque en frío
- [CLAVE] Testigos del cuadro se encienden al dar contacto — ayuda: Si el del motor o airbag no se enciende, puede estar anulado
- Arranque rápido, sin dar muchas vueltas
- Encender el aire acondicionado al ralentí: las vueltas suben un poco y se quedan estables
- [CLAVE] Sin traqueteos largos tras arrancar
- [CLAVE] Escape sin humo azul (aceite) ni negro; vapor blanco que desaparece es normal — ayuda: Humo blanco que sigue = refrigerante
- Ralentí estable, sin tirones ni vibraciones
- Con el capó abierto: sin silbidos, golpeteos ni ruidos metálicos
- Interior del tubo de escape: hollín seco, no aceitoso

### Bajos sin elevador (tumbado con linterna)
- Mirar el suelo donde estaba aparcado: sin manchas de aceite o líquido
- [CLAVE] Bajos, estribos y largueros sin óxido fuerte, golpes ni soldaduras — ayuda: Mirar por delante, por detrás y por los laterales
- Pasos de rueda por dentro sin óxido ni restos de golpe — ayuda: Girar el volante a tope para ver los delanteros
- Sin fugas en cárter, caja DSG ni bajo el motor — ayuda: Mirar desde delante con la linterna
- Escape: sin óxido grave, golpes ni piezas no originales — ayuda: Escapes de competición = problema de ITV
- Escape bien sujeto: empujarlo con la mano en frío, sin golpes
- Protectores de bajos completos, sin roces fuertes
- Amortiguadores sin aceite por fuera (mirar detrás de cada rueda)
- Empujar fuerte cada esquina hacia abajo: sube y para, sin rebotar — ayuda: Si rebota, amortiguador gastado
- Muelles sin roturas (visibles con la rueda girada)
- Guardapolvos de transmisiones delanteras sin roturas ni grasa salpicada — ayuda: Girar el volante a tope
- Latiguillos de freno sin grietas
- Sin tierra, hierba o golpes raros en los bajos — ayuda: Coche usado fuera de carretera o en circuito

### Frenos y ruedas
- Pastillas: mirar el grosor por la llanta — ayuda: Menos de 3-4 mm = cambiar pronto, negociar
- Discos sin labio grande ni surcos profundos
- Pinzas de freno de serie y sin fugas
- Freno de mano sujeta el coche en pendiente
- Neumáticos: profundidad de 3 mm o más
- Neumáticos: fecha DOT de menos de 6 años — ayuda: Los 4 dígitos del flanco: semana y año
- Neumáticos: misma marca por eje, desgaste uniforme, sin bultos — ayuda: Desgaste por dentro = alineación o suspensión
- Medida de neumáticos igual a la de la ficha
- Kit antipinchazos o rueda de repuesto, gato y llave de ruedas
- Herramientas, triángulo y anilla de remolque del coche en su sitio

### XTOOL: diagnóstico
- [CLAVE] Contacto puesto, Escaneo automático hecho e informe guardado sin borrar averías
- Km de cada avería apuntados (motor 01, DSG 02, ABS 03)
- [CLAVE] Leer kilometraje: ningún valor mayor que el del cuadro
- [CLAVE] Airbag (15) sin averías
- [CLAVE] DSG (02) sin averías de embragues ni de mecatrónica
- Motor (01) sin averías de turbo, presión, mezcla o encendido
- Averías borradas hace muy poco: preguntar por qué — ayuda: Contadores a cero o muy pocos ciclos
- Fotos del escaneo y de los km enviadas a Claude

### XTOOL: datos en vivo (motor 01)
- Batería: 12,4-12,7 V con el motor apagado y 13,8-14,5 V en marcha — ayuda: Menos = batería o alternador
- Temperatura del refrigerante sube hasta unos 90 °C y se mantiene
- Fallos de encendido por cilindro a cero en ralentí — ayuda: Si sube en uno, bujía, bobina o inyector
- Correcciones de mezcla (fuel trims) dentro de ±10 % aprox.
- Presión de turbo pedida y real parecidas a fondo (en la prueba, con acompañante) — ayuda: Que lo mire otra persona, no el conductor
- Temperatura del aceite del DSG normal tras la prueba (canal 02)

### Interior y electrónica
- [CLAVE] Desgaste de volante, pomo, pedales y asiento acorde con los km — ayuda: Muy gastado con pocos km = sospecha
- Orejeta lateral del asiento del conductor sin roturas — ayuda: Desgaste típico al entrar y salir
- [CLAVE] Testigos se apagan al arrancar y ninguno se queda encendido
- Aviso de servicio del cuadro coherente con el historial — ayuda: Km y días hasta la próxima revisión
- Aire acondicionado: sale frío en pocos minutos (menos de 10 °C en la rejilla)
- Calefacción, ventilador en todas las velocidades y desempañado
- Luces: cortas, largas, posición, intermitentes, freno, marcha atrás, antiniebla
- Cierre centralizado y mandos de la llave; retrovisores eléctricos y plegado
- Navegación: pantalla sin píxeles muertos y táctil que responde
- Radio, Bluetooth, USB y todos los altavoces
- Limpiaparabrisas, lavaparabrisas y lavafaros
- Claxon, cinturones (que recojan bien) y ajuste de asientos
- Sensores de aparcamiento, techo y asientos calefactados si los lleva
- Techo interior sin manchas de agua
- Sin olor a humedad, tabaco o animales; moqueta seca bajo las alfombrillas
- Maletero seco y sin agua en el hueco de la rueda
- Bajo el volante: sin cables añadidos ni aparatos raros — ayuda: Localizadores o tuning
- Sin agujeros de accesorios quitados en salpicadero o consola
- Airbags sin tapas cambiadas y volante original
- Etiquetas de los cinturones y fecha de las lunas acordes con el año del coche — ayuda: Piezas más nuevas = posible golpe
- Pegatina del último cambio de aceite (puerta, vano motor o libro)
- Guantera, reposabrazos, parasoles y tapas sin roturas
- Luneta térmica, luz de matrícula, luces interiores y toma de 12 V
- Abrir y cerrar con la llave en la cerradura de la puerta
- Manual del coche y documentación de la radio o navegación

### Prueba en carretera (20 min mínimo)
- Con el freno pisado en D: arranca suave, sin golpe al meter la marcha
- [CLAVE] DSG: cambios suaves, sin tirones en 1-2 ni al reducir
- Arrancar en pendiente y maniobrar despacio sin vibraciones — ayuda: Vibración = embrague del DSG gastado
- Marcha atrás entra suave y sin golpe
- Modo manual y levas del volante funcionan
- El turbo empuja con fuerza y sin humo al acelerar a fondo
- Sin tirones ni fallos al acelerar en marchas largas a pocas vueltas — ayuda: Fallos de encendido o carbonilla
- Frena recto, sin vibración en el volante ni en el pedal
- Dirección recta: suelta un momento el volante en recta
- Sin ruidos en baches, badenes ni curvas
- Sin zumbido que cambia con la velocidad en autopista — ayuda: Rodamiento de rueda
- Sin silbidos raros del turbo
- Temperatura del motor estable
- Velocidad de crucero, ESP y limitador funcionan
- Giros cerrados a tope en un aparcamiento: sin chasquidos — ayuda: Chasquidos = transmisiones
- Volante girado a tope en parado: sin crujidos ni ruidos de la dirección
- Frenada fuerte (con seguridad): el ABS actúa y el coche no se va de lado
- Aceleración fuerte en 2.ª y 3.ª: sin tirones ni cortes
- En llano, al soltar el freno en D avanza suave, sin sacudidas
- Sin ruidos de viento o golpeteos de plásticos raros

### Después de la prueba
- [CLAVE] Repetir escaneo XTOOL: sin averías nuevas
- Ningún testigo encendido
- Mirar debajo del coche parado: sin goteos
- Sin olor a quemado, aceite o refrigerante
- Ventilador del radiador funciona con el motor caliente
- Arrancar de nuevo en caliente: arranque rápido y ralentí estable
- Nivel de aceite otra vez, con el coche parado unos minutos
- Tocar las llantas: todas igual de calientes — ayuda: Una mucho más caliente = freno agarrotado

### Negociación y pago
- Lista de defectos encontrados con su coste para negociar — ayuda: Neumáticos, pastillas, aceite DSG…
- [CLAVE] Precio final, garantía y lo que incluye, todo por escrito
- [CLAVE] Recibo de la señal y de cada pago
- [CLAVE] Pago por transferencia al titular o al concesionario, nunca en efectivo sin recibo
- [CLAVE] Recibir: Teil I, Teil II, COC, Kaufvertrag, factura, libro y facturas, 2 llaves
- Fotos del coche entero y del cuadro con los km el día de la entrega

### Viaje de vuelta a España
- [CLAVE] Placas de exportación o de traslado montadas y seguro en vigor
- [CLAVE] Todos los papeles dentro del coche (copias en el móvil)
- Chaleco reflectante y triángulos
- Neumáticos de invierno o all season, o cadenas — ayuda: En diciembre hay zonas con obligación en Alemania y Francia
- Ruta revisada: peajes y zonas de bajas emisiones (ZFE) en Francia
- Niveles, presión de neumáticos y depósito lleno antes de salir — ayuda: Gasolina de 98
- XTOOL en el coche por si sale un testigo durante el viaje
`

export interface PlantillaPunto { texto: string; ayuda: string | null; clave: boolean }
export interface PlantillaSeccion { titulo: string; puntos: PlantillaPunto[] }

/** Convierte el texto de la plantilla en secciones y puntos (en orden) */
export function parsePlantilla(text: string): PlantillaSeccion[] {
    const secciones: PlantillaSeccion[] = []
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim()
        if (line.startsWith("### ")) {
            secciones.push({ titulo: line.slice(4).trim(), puntos: [] })
        } else if (line.startsWith("- ")) {
            const actual = secciones.at(-1)
            if (!actual) throw new Error(`Punto fuera de una sección: ${line}`)
            let body = line.slice(2).trim()
            const clave = body.startsWith("[CLAVE]")
            if (clave) body = body.slice("[CLAVE]".length).trim()
            const [texto, ayuda] = body.split(/\s+—\s+ayuda:\s+/)
            actual.puntos.push({ texto: texto.trim(), ayuda: ayuda?.trim() || null, clave })
        }
    }
    return secciones
}

export const PLANTILLA_INICIAL: PlantillaSeccion[] = parsePlantilla(PLANTILLA_TEXTO)

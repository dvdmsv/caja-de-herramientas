"""Relaciona llamadas en superíndice con notas al pie impresas."""
from __future__ import annotations

import re
from collections import Counter, defaultdict
from dataclasses import replace
from typing import TYPE_CHECKING, Callable

if TYPE_CHECKING:
    from api.pdf_estructura import Linea, Tramo

_ENTRE_SIGNOS = r'\([1-9][0-9]{0,2}\)|\[[1-9][0-9]{0,2}\]'
_MARCA = r'(?:[1-9][0-9]{0,2}|[*†‡]|' + _ENTRE_SIGNOS + ')'
_LLAMADA = re.compile(_MARCA)
_NOTA = re.compile(r'^\s*(' + _MARCA + r')[.)]?\s+\S')
# Estas marcas se reconocen por su escritura, sin mirar el tamaño ni la altura:
# el superíndice como carácter propio («hora¹») y el número entre signos («(1)»).
_SUPERINDICES = str.maketrans('⁰¹²³⁴⁵⁶⁷⁸⁹', '0123456789')
_MARCA_PROPIA = re.compile(r'([⁰¹²³⁴⁵⁶⁷⁸⁹]+|' + _ENTRE_SIGNOS + ')')
_ANTES_DE_LLAMADA = re.compile(r'[^\W\d_]|[.,;:)\]”»]')
# Los exponentes de una medida («25 m³») se imprimen igual que una llamada.
_EXPONENTE = re.compile(r'(?:^|[\s\d/·])[kcdmµ]?m$')
_NOTA_CON_SIGNO = re.compile(r'^\s*' + _MARCA + r'[.)]\s+\S')
_FRASE_CERRADA = re.compile(r'[.!?:;…][)\]»”"\']*$')

# Desde aquí hacia abajo, en proporción al alto de la página, se buscan las notas.
_PIE = 0.75


def _centro(linea: Linea) -> tuple[float, float]:
    return round((linea.x0 + linea.x1) / 2, 1), round((linea.y0 + linea.y1) / 2, 1)


Llamada = tuple['Linea', 'Tramo', float]


def _marca_de(tramo: Tramo) -> str:
    return tramo.texto.strip().translate(_SUPERINDICES)


def _separar_marcas_propias(lineas: list[Linea]) -> None:
    for linea in lineas:
        if _MARCA_PROPIA.search(linea.texto):
            linea.tramos = [replace(tramo, texto=parte) for tramo in linea.tramos
                            for parte in _MARCA_PROPIA.split(tramo.texto) if parte]


def _elevada(marca: Tramo, vecino: Tramo) -> bool:
    if _LLAMADA.fullmatch(_marca_de(marca)) is None:
        return False
    return (_MARCA_PROPIA.fullmatch(marca.texto) is not None or marca.tamano <= vecino.tamano * 0.85
            and marca.base_y is not None and vecino.base_y is not None
            and vecino.base_y - marca.base_y >= vecino.tamano * 0.18)


def _marca_elevada(linea: Linea) -> str | None:
    """La marca de una nota impresa en superíndice, que suele ir pegada a su texto."""
    tramos = [tramo for tramo in linea.tramos if tramo.texto.strip()]
    return _marca_de(tramos[0]) if len(tramos) > 1 and _elevada(*tramos[:2]) else None


def _abre_nota(linea: Linea, sin_signo: bool = True) -> bool:
    return bool(linea.nota_al_pie or _marca_elevada(linea) or (_NOTA if sin_signo else _NOTA_CON_SIGNO).match(linea.texto))


def _marcar(nota: Linea) -> None:
    nota.nota_al_pie = True
    if _marca_elevada(nota):
        # «²2019 fue…» se leería «22019» al perder el superíndice.
        indice = next(i for i, tramo in enumerate(nota.tramos) if tramo.texto.strip())
        marca, texto = nota.tramos[indice], nota.tramos[indice + 1]
        if not marca.texto[-1:].isspace() and not texto.texto[:1].isspace():
            texto.texto = ' ' + texto.texto


def _leer_marcas(lineas: list[Linea], alto: float) -> tuple[dict[str, list[Llamada]], dict[str, list[Linea]]]:
    llamadas: dict[str, list[Llamada]] = defaultdict(list)
    notas: dict[str, list[Linea]] = defaultdict(list)
    inicio_pie = alto * _PIE
    for linea in lineas:
        if linea.y0 >= inicio_pie:
            nota = _NOTA.match(linea.texto)
            marca = _marca_elevada(linea) or (nota and nota[1])
            if marca:
                notas[marca].append(linea)
            continue
        for previo, tramo in zip(linea.tramos, linea.tramos[1:]):
            marca = _marca_de(tramo)
            anterior = previo.texto.rstrip()[-1:]
            if (_ANTES_DE_LLAMADA.fullmatch(anterior) and _elevada(tramo, previo)
                    and not (marca in ('2', '3') and _EXPONENTE.search(previo.texto.rstrip()))):
                llamadas[marca].append((linea, tramo, previo.tamano))
    return llamadas, notas


def _enlazar(marca: str, referencia: Llamada, nota: Linea, pagina: int, pagina_nota: int,
             registrar: Callable[[int, tuple[float, float]], str]) -> None:
    if not nota.nota_al_pie:
        return
    origen, llamada, _ = referencia
    indice = next(i for i, t in enumerate(nota.tramos) if t.texto.strip())
    primero = nota.tramos[indice]
    comienzo = len(primero.texto) - len(primero.texto.lstrip())
    final = comienzo + len(marca)
    if llamada.enlace or primero.enlace or primero.texto[comienzo:final].translate(_SUPERINDICES) != marca:
        return
    llamada.enlace = registrar(pagina_nota, _centro(nota))
    vuelta = registrar(pagina, _centro(origen))
    nota.tramos[indice:indice + 1] = [replace(primero, texto=primero.texto[:final], enlace=vuelta)]
    if primero.texto[final:]:
        nota.tramos.insert(indice + 1, replace(primero, texto=primero.texto[final:]))


def _firma_de_pie(linea: Linea) -> tuple[str, int]:
    return re.sub(r'\d+', '#', linea.texto.strip()), round(linea.y0)


def _recoger(nota: Linea, ultima: Linea, lineas: list[Linea], derecha: float, pies: Counter) -> Linea:
    """Pasa a la nota los renglones que la continúan en la página y devuelve el último."""
    tamano = nota.tamano
    for linea in sorted(lineas, key=lambda l: l.y0):
        hueco = linea.y0 - ultima.y1
        if linea.y0 <= ultima.y0 + tamano * 0.5 or abs(linea.x0 - nota.x0) >= tamano * 3:
            continue
        cerrada = _FRASE_CERRADA.search(ultima.texto.rstrip())
        corta = ultima.x1 < derecha - (derecha - nota.x0) * 0.25
        # «17 de mayo» puede ser el renglón siguiente; «3. El código», otra nota.
        if (hueco >= tamano * 0.6 or abs(linea.tamano - tamano) > 0.5 or _abre_nota(linea, bool(cerrada)) or (cerrada and corta)
                or pies[_firma_de_pie(linea)] > 1):
            break
        nota.seguidas.append(linea)
        ultima = linea
    recogidas = {id(linea) for linea in nota.seguidas}
    lineas[:] = [linea for linea in lineas if id(linea) not in recogidas]
    return ultima


def _continuacion(nota: Linea, ultima: Linea, lineas: list[Linea], alto: float, pies: Counter) -> Linea | None:
    """El renglón que sigue a una nota cortada por el final del folio.

    Unir dos textos ajenos es peor que dejar la nota en dos párrafos: sólo se
    acepta si la frase quedó a medias y el pie siguiente la retoma.
    """
    tamano = nota.tamano
    candidata = min((linea for linea in lineas if linea.y0 >= alto * _PIE and pies[_firma_de_pie(linea)] < 2),
                    key=lambda l: (l.y0, l.x0), default=None)
    if (candidata is None or _abre_nota(candidata, False)
            or abs(candidata.tamano - tamano) > 0.5 or abs(candidata.x0 - nota.x0) >= tamano * 3):
        return None
    if not (ultima.texto.rstrip().endswith('-') or candidata.texto.lstrip()[:1].islower()):
        return None
    encima = [linea for linea in lineas if linea.y0 < candidata.y0]
    seguida = any(candidata.y0 - linea.y1 < tamano * 0.6 and abs(linea.tamano - tamano) <= 0.5 for linea in encima)
    return candidata if not seguida and any(tamano <= linea.tamano * 0.82 for linea in encima) else None


def _completar_notas(paginas: list[tuple[int, list[Linea], float]]) -> None:
    pies = Counter(firma for _, lineas, alto in paginas
                   for firma in {_firma_de_pie(linea) for linea in lineas if linea.y0 >= alto * _PIE})
    abierta: tuple[Linea, Linea] | None = None
    anterior = None
    for numero, lineas, alto in paginas:
        derecha = max((linea.x1 for linea in lineas), default=0)
        notas = sorted((linea for linea in lineas if linea.nota_al_pie), key=lambda l: l.y0)
        ultima = None
        if abierta and numero == anterior + 1:
            nota, cortada = abierta
            ultima = _continuacion(nota, cortada, lineas, alto, pies)
            if ultima:
                nota.seguidas.append(ultima)
                lineas[:] = [linea for linea in lineas if linea is not ultima]
                ultima = _recoger(nota, ultima, lineas, derecha, pies)
        for nota in notas:
            ultima = _recoger(nota, nota, lineas, derecha, pies)
            if ultima is not nota:
                # La caja abarca sus renglones: de ella depende el orden de lectura.
                nota.x1, nota.y1 = max(nota.x1, *(l.x1 for l in nota.seguidas)), ultima.y1
        abierta = None
        if ultima and not _FRASE_CERRADA.search(ultima.texto.rstrip()) and ultima.x1 >= derecha - (derecha - nota.x0) * 0.25 \
                and not any(l.y0 > ultima.y0 and _abre_nota(l) for l in lineas):
            abierta = nota, ultima
        anterior = numero


def enlazar_notas(paginas: list[tuple[int, list[Linea], float]],
                  registrar: Callable[[int, tuple[float, float]], str]) -> None:
    for _, lineas, _ in paginas:
        _separar_marcas_propias(lineas)
    lecturas = [(numero, alto, *_leer_marcas(lineas, alto)) for numero, lineas, alto in paginas]
    for numero, _, llamadas, notas in lecturas:
        for marca, candidatas in notas.items():
            referencias = llamadas.get(marca, [])
            if not referencias:
                continue
            tamano_cuerpo = max(tamano for _, _, tamano in referencias)
            for candidata in candidatas:
                if candidata.tamano <= tamano_cuerpo * 0.82:
                    _marcar(candidata)
            if len(candidatas) == len(referencias) == 1:
                _enlazar(marca, referencias[0], candidatas[0], numero, numero, registrar)

    for anterior, siguiente in zip(lecturas, lecturas[1:]):
        numero, alto, llamadas, notas = anterior
        numero_siguiente, _, llamadas_siguientes, notas_siguientes = siguiente
        if numero_siguiente != numero + 1:
            continue
        for marca, referencias in llamadas.items():
            candidatas = notas_siguientes.get(marca, [])
            # El emparejamiento local tiene prioridad, incluso si es ambiguo.
            if marca in notas or marca in llamadas_siguientes or not candidatas:
                continue
            tardias = [referencia for referencia in referencias if referencia[0].y0 >= alto * 0.60]
            if not tardias:
                continue
            tamano_cuerpo = max(tamano for _, _, tamano in tardias)
            for candidata in candidatas:
                if candidata.tamano <= tamano_cuerpo * 0.82:
                    _marcar(candidata)
            if len(candidatas) == len(referencias) == 1:
                _enlazar(marca, tardias[0], candidatas[0], numero, numero_siguiente, registrar)

    _completar_notas(paginas)

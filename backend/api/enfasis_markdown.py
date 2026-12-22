"""Negrita y cursiva de un texto que Office guarda a trozos.

PowerPoint parte una palabra en varios trozos con el mismo formato, y cerrar y
abrir en cada uno daba «**ne****gri**». Android hace lo mismo en
`core/local/enfasis.ts`.
"""
import re

NEGRITA, CURSIVA = 1, 2
_MARCAS = ((NEGRITA, '**'), (CURSIVA, '*'))
_EXTREMOS = re.compile(r'(\s*)(.*?)(\s*)\Z', re.S)


def unir_trozos(trozos) -> str:
    """Une pares `(texto, formato)` abriendo y cerrando el énfasis sólo donde cambia."""
    partes = []
    for texto, formato in trozos:
        # Los espacios de los extremos van aparte: «**negrita **» no se lee como énfasis.
        antes, centro, despues = _EXTREMOS.match(texto).groups()
        partes.extend((t, f) for t, f in ((antes, None), (centro, formato), (despues, None)) if t)

    salida, activo = [], 0

    def cambiar(nuevo):
        nonlocal activo
        primera = next((i for i, (bit, _) in enumerate(_MARCAS) if (activo ^ nuevo) & bit), None)
        if primera is None:
            return
        salida.extend(marca for bit, marca in reversed(_MARCAS[primera:]) if activo & bit)
        salida.extend(marca for bit, marca in _MARCAS[primera:] if nuevo & bit)
        activo = nuevo

    for i, (texto, formato) in enumerate(partes):
        if formato is None:
            siguiente = next((f for _, f in partes[i + 1:] if f is not None), 0)
            # Lo que sigue abierto a los dos lados del espacio no se cierra.
            comun = 0
            for bit, _ in _MARCAS:
                if (activo ^ siguiente) & bit:
                    break
                comun |= activo & bit
            cambiar(comun)
        else:
            cambiar(formato)
        salida.append(texto)
    cambiar(0)
    return ''.join(salida)

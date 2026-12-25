"""Dónde ha fallado algo, sin decir con qué.

Es lo que viaja en la `causa` de una respuesta de error, para el informe que la
persona puede enviar si quiere (`core/informe-fallos.ts`). Lleva la clase del
error y los puntos del código por los que pasó, y **nunca el mensaje**: el de
una biblioteca suele traer la ruta o el nombre del archivo. Tampoco rutas del
equipo, que llevan dentro el usuario de Windows.

Por eso se construye con lo que se sabe seguro (los marcos de la traza) y no
limpiando un texto. El navegador vuelve a validar cada campo.
"""
import os
import re

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MAXIMO_PUNTOS = 6
_TIPO = re.compile(r'[^\w.$-]')


def _modulo(archivo: str) -> str | None:
    """`api/tools/unir_pdf`; de lo que no es del proyecto, sólo el paquete y el módulo."""
    if archivo.startswith('<'):
        return None
    ruta = archivo.replace('\\', '/')
    raiz = RAIZ.replace('\\', '/') + '/'
    if ruta.startswith(raiz) and 'site-packages/' not in ruta:
        ruta = ruta[len(raiz):]
    elif 'site-packages/' in ruta:
        ruta = '/'.join(ruta.rsplit('site-packages/', 1)[1].split('/')[-2:])
    elif os.path.isabs(archivo) or ':' in ruta or ruta.startswith('/'):
        ruta = ruta.rsplit('/', 1)[-1]
    return ruta.removesuffix('.py').removesuffix('.pyc')


def de(err: BaseException) -> dict:
    """La clase del error y por dónde pasó, empezando por donde saltó."""
    puntos = []
    traza = err.__traceback__
    while traza is not None:
        codigo = traza.tb_frame.f_code
        modulo = _modulo(codigo.co_filename)
        if modulo:
            puntos.append(f'{modulo}:{traza.tb_lineno} {codigo.co_name}')
        traza = traza.tb_next
    return {'tipo': type(err).__name__[:60], 'puntos': puntos[::-1][:MAXIMO_PUNTOS]}


def de_programa(programa: str, codigo: int) -> dict:
    """Un programa externo que ha acabado mal: cuál y con qué código."""
    return {'tipo': _TIPO.sub('', f'{programa}.codigo{codigo}')[:60], 'puntos': []}

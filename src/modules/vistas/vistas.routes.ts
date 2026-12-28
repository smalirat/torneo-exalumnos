import { Router } from 'express';
import { prisma } from '../../lib/prisma';
import { NotFoundError } from '../../utils/AppError';
import { obtenerStandings } from '../standings/standings.service';
import { listarPartidos } from '../partidos/partidos.service';
import { listarGoleadores } from '../goleadores/goleadores.service';
import { listarFiguras } from '../figuras/figuras.service';
import { listarImbatibles } from '../imbatibles/imbatibles.service';
import {   listarAmonestados, listarSancionados } from '../sanciones/sanciones.service';
import { obtenerHistorialCampeones } from '../campeones/campeones.service';
import { asyncViewHandler } from './vistaErrorHandler';

export const vistasRouter = Router();

vistasRouter.get(
  '/',
  asyncViewHandler(async (req, res) => {
    const torneosRaw = await prisma.torneo.findMany({
      include: { 
        temporada: true, 
        categorias: { 
          include: { 
            zonas: { orderBy: { nombre: 'asc' } },
            inscripciones: { select: { id: true } },
            partidos: { select: { id: true } }
          }, 
          orderBy: { nombre: 'asc' } 
        } 
      },
      orderBy: [{ temporada: { anio: 'desc' } }, { nombre: 'asc' }],
    });

    const torneos = torneosRaw.filter(t => 
      t.categorias.some(c => c.inscripciones.length > 0 || c.partidos.length > 0)
    );

    if (torneos.length === 0) {
      return res.render('home', { titulo: 'Inicio', torneos: [], secciones: [], ultimosPartidosGlobales: [] });
    }

    const torneoSeleccionado = torneos.find(t => t.id === Number(req.query.torneoId)) || torneos[0];

    const totalCategorias = torneoSeleccionado.categorias.length;
    const totalZonasTotales = torneoSeleccionado.categorias.reduce((acc, cat) => acc + cat.zonas.length, 0);
    const hayMúltiplesCategorias = totalCategorias > 1;
    const hayZonas = totalZonasTotales > 0;

    const secciones: any[] = [];
    const idsCategoriasTorneo = torneoSeleccionado.categorias.map(c => c.id);

    const todosLosPartidosTorneo = await prisma.partido.findMany({
      where: {
        categoriaId: { in: idsCategoriasTorneo },
        estado: 'JUGADO',
      },
      include: { equipoLocal: true, equipoVisitante: true, categoria: true, zona: true },
      orderBy: { fecha: 'desc' },
      take: 15, 
    });

    const proximosPartidosTorneo = await prisma.partido.findMany({
      where: {
        categoriaId: { in: idsCategoriasTorneo },
        estado: 'PENDIENTE',
      },
      include: { equipoLocal: true, equipoVisitante: true, categoria: true, zona: true },
      orderBy: { fecha: 'asc' }, // Los más próximos primero
      take: 15,
    });

    for (const categoria of torneoSeleccionado.categorias) {
      if (categoria.zonas.length > 0) {
        for (const zona of categoria.zonas) {
          const tabla = await obtenerStandings(categoria.id, zona.id);
          
          let tituloSeccion = zona.nombre;
          if (hayMúltiplesCategorias) {
            tituloSeccion = `Categoría ${categoria.nombre} - ${zona.nombre}`;
          }

          secciones.push({
            tituloSeccion,
            categoriaId: categoria.id,
            zonaId: zona.id,
            tabla,
          });
        }
      } else {
        const tabla = await obtenerStandings(categoria.id);
        
        let tituloSeccion = `Categoría ${categoria.nombre}`;
        if (!hayMúltiplesCategorias && !hayZonas) {
          tituloSeccion = `Tabla General`;
        }

        secciones.push({
          tituloSeccion,
          categoriaId: categoria.id,
          zonaId: null,
          tabla,
        });
      }
    }

    res.render('home', { 
      titulo: 'Inicio', 
      torneos, 
      torneoSeleccionado, 
      secciones,
      ultimosPartidosGlobales: todosLosPartidosTorneo,
      proximosPartidosGlobales: proximosPartidosTorneo
    });
  }),
);

vistasRouter.get(
  '/standings',
  asyncViewHandler(async (req, res) => {
    const categoriaId = Number(req.query.categoriaId);
    const zonaId = req.query.zonaId ? Number(req.query.zonaId) : undefined;
    if (!categoriaId) {
      res.redirect('/panel');
      return;
    }
    const categoria = await prisma.categoria.findUnique({
      where: { id: categoriaId },
      include: { torneo: { include: { temporada: true } } },
    });
    if (!categoria) throw new NotFoundError('Categoria', categoriaId);
    const zona = zonaId ? await prisma.zona.findUnique({ where: { id: zonaId } }) : null;
    const tabla = await obtenerStandings(categoriaId, zonaId);
    res.render('standings', { titulo: 'Posiciones', tabla, categoria, zona, torneo: categoria.torneo });
  }),
);

import { obtenerStandings } from '../standings/standings.service';

vistasRouter.get(
  '/partidos',
  asyncViewHandler(async (req, res) => {
    // 1. Obtenemos torneos, pero solo los que TIENEN partidos cargados
    const torneosRaw = await prisma.torneo.findMany({
      include: { 
        temporada: true, 
        categorias: { 
          include: { 
            zonas: true, 
            partidos: { select: { id: true } } // Verificamos existencia de partidos
          }, 
          orderBy: { nombre: 'asc' } 
        } 
      },
      orderBy: [{ temporada: { anio: 'desc' } }, { nombre: 'asc' }],
    });

    // Filtramos: Torneos donde al menos una categoría tenga partidos
    const torneos = torneosRaw.filter(t => t.categorias.some(c => c.partidos.length > 0));

    if (torneos.length === 0) {
      return res.render('partidos', { torneos: [], partidosJornada: [], tabla: [] });
    }

    // 2. Selección de Torneo, Categoría y Zona
    const torneoSeleccionado = torneos.find(t => t.id === Number(req.query.torneoId)) || torneos[0];
    const categoriaSeleccionada = torneoSeleccionado.categorias.find(c => c.id === Number(req.query.categoriaId)) || torneoSeleccionado.categorias[0];
    let zonaSeleccionada = null;
    if (categoriaSeleccionada && categoriaSeleccionada.zonas.length > 0) {
      zonaSeleccionada = categoriaSeleccionada.zonas.find(z => z.id === Number(req.query.zonaId)) || categoriaSeleccionada.zonas[0];
    }

    // 3. Determinar qué sub-pestaña estamos viendo
    const subseccion = req.query.subseccion || 'resultados'; // 'resultados', 'posiciones', 'proximos'
    
    let tabla: any[] = [];
    let partidosJornada: any[] = [];
    let jornadasDisponibles: number[] = [];
    let jornadaActual: number | null = null;
    let fechaJornadaStr = '';

    // LÓGICA DE REUTILIZACIÓN: Elegimos qué cargar según la pestaña
    if (subseccion === 'posiciones') {
      // Reutilizamos el servicio de posiciones para insertarlo en esta vista
      tabla = await obtenerStandings(categoriaSeleccionada.id, zonaSeleccionada ? zonaSeleccionada.id : undefined);
      
    } else {
      // Traemos todos los partidos para calcular el fixture
      const todosLosPartidos = await prisma.partido.findMany({
        where: {
          categoriaId: categoriaSeleccionada.id,
          zonaId: zonaSeleccionada ? zonaSeleccionada.id : null,
        },
        include: { equipoLocal: true, equipoVisitante: true },
        orderBy: { fecha: 'asc' }
      });

      // Si es "resultados", buscamos las fechas (jornadas) que ya tienen partidos jugados
      // Si es "proximos", buscamos fechas con partidos pendientes
      let partidosFiltrados = todosLosPartidos;
      if (subseccion === 'resultados') {
        partidosFiltrados = todosLosPartidos.filter(p => p.estado === 'JUGADO');
      } else if (subseccion === 'proximos') {
        partidosFiltrados = todosLosPartidos.filter(p => p.estado === 'PENDIENTE');
      }

      jornadasDisponibles = [...new Set(partidosFiltrados.map(p => p.jornada))].sort((a, b) => a - b);

      if (jornadasDisponibles.length > 0) {
        // Determinamos qué fecha mostrar
        if (req.query.jornada && jornadasDisponibles.includes(Number(req.query.jornada))) {
          jornadaActual = Number(req.query.jornada);
        } else {
          // Por defecto: la última jugada para resultados, la primera pendiente para próximos
          jornadaActual = subseccion === 'resultados' 
            ? jornadasDisponibles[jornadasDisponibles.length - 1] 
            : jornadasDisponibles[0];
        }

        // De la jornada elegida, traemos TODOS los partidos (por si alguno de esa misma fecha se suspendió)
        partidosJornada = todosLosPartidos.filter(p => p.jornada === jornadaActual);
        
        if (partidosJornada.length > 0 && partidosJornada[0].fecha) {
          fechaJornadaStr = new Date(partidosJornada[0].fecha).toLocaleDateString('es-AR', {
            day: 'numeric', month: 'long', year: 'numeric'
          });
        }
      }
    }

    res.render('partidos', {
      titulo: 'Fixture y Resultados',
      activeTab: 'partidos', // Tab global (Navbar principal)
      subseccion,            // Sub-tab interno
      torneos,
      torneoSeleccionado,
      categoriaSeleccionada,
      zonaSeleccionada,
      tabla,
      jornadasDisponibles,
      jornadaActual,
      partidosJornada,
      fechaJornadaStr
    });
  })
);

async function obtenerTorneoOrFallar(torneoId: number) {
  const torneo = await prisma.torneo.findUnique({ where: { id: torneoId }, include: { temporada: true } });
  if (!torneo) throw new NotFoundError('Torneo', torneoId);
  return torneo;
}
vistasRouter.get(
  '/goleadores',
  asyncViewHandler(async (req, res) => {
    const torneoId = Number(req.query.torneoId);
    if (!torneoId) {
      res.redirect('/panel');
      return;
    }
    const [datos, torneo] = await Promise.all([listarGoleadores(torneoId), obtenerTorneoOrFallar(torneoId)]);
    const filas = datos.map((d) => ({ jugador: d.jugador, valor: d.goles }));
    res.render('ranking-jugador', { titulo: 'Goleadores', torneo, filas, columnaValor: 'Goles' });
  }),
);
vistasRouter.get(
  '/figuras',
  asyncViewHandler(async (req, res) => {
    const torneoId = Number(req.query.torneoId);
    if (!torneoId) {
      res.redirect('/panel');
      return;
    }
    const [datos, torneo] = await Promise.all([listarFiguras(torneoId), obtenerTorneoOrFallar(torneoId)]);
    const filas = datos.map((d) => ({ jugador: d.jugador, valor: d.veces }));
    res.render('ranking-jugador', { titulo: 'Figuras', torneo, filas, columnaValor: 'Veces figura' });
  }),
);
vistasRouter.get(
  '/imbatibles',
  asyncViewHandler(async (req, res) => {
    const torneoId = Number(req.query.torneoId);
    if (!torneoId) {
      res.redirect('/panel');
      return;
    }
    const [datos, torneo] = await Promise.all([listarImbatibles(torneoId), obtenerTorneoOrFallar(torneoId)]);
    const filas = datos.map((d) => ({ jugador: d.jugador, valor: d.golesRecibidos }));
    res.render('ranking-jugador', { titulo: 'Imbatibles', torneo, filas, columnaValor: 'Goles recibidos' });
  }),
);
vistasRouter.get(
  '/sancionados',
  asyncViewHandler(async (req, res) => {
      const torneoId =
        Number(
          req.query.torneoId,
        );
      if (!torneoId) {
        res.redirect(
          '/panel',
        );
        return;
      }
      const [
        sancionados,
        amonestados,
        torneo,
      ] =
        await Promise.all([
          listarSancionados(
            torneoId,
          ),
          listarAmonestados(
            torneoId,
          ),
          obtenerTorneoOrFallar(
            torneoId,
          ),
        ]);
      res.render(
        'sancionados',
        {
          titulo:
            'Disciplina',
          sancionados,
          amonestados,
          torneo,
        },
      );
    },
  ),
);
vistasRouter.get(
  '/campeones',
  asyncViewHandler(async (_req, res) => {
    const { historial, maximosCampeones } = await obtenerHistorialCampeones();
    res.render('campeones', { titulo: 'Campeones', historial, maximosCampeones });
  }),
);
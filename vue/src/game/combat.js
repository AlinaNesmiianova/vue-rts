import {
  canAttack, isBuilding, isObstacle, isResource, isUnit, stepToTarget, typeOf,
} from './entities.js'
import { TERRAIN_TYPES } from './map.js'
import { advanceUnit, routeUnit } from './pathfinding.js'
import { canUseUnitTerrain } from './placement.js'

// ближняя атака: расстояние от края объекта, а не от его центра
const ATTACK_RANGE = 0.65

export const distanceToTarget = (unit, target) => {
  if (isBuilding(target)) {
    const half = typeOf(target).size / 2
    const dx = Math.max(0, Math.abs(unit.x - target.x) - half)
    const dy = Math.max(0, Math.abs(unit.y - target.y) - half)
    return Math.hypot(dx, dy)
  }

  return Math.max(0, Math.hypot(unit.x - target.x, unit.y - target.y) - typeOf(target).size / 2)
}

// цель на чужой местности (сирена в реке, оборотень на берегу) достать можно только у кромки:
// вокруг цели на расстоянии удара должна быть хоть одна точка, где атакующий может стоять
const canReach = (map, unit, enemy, contactDistance) => {
  const type = typeOf(unit)
  if ((typeOf(enemy).terrain ?? TERRAIN_TYPES.LAND) === type.terrain) return true
  const radius = typeOf(enemy).size / 2 + contactDistance - 0.05
  const angles = Array.from({ length: 16 }, (_, index) => (index * Math.PI) / 8)
  return angles.some((angle) => canUseUnitTerrain(map, [], type, {
    x: enemy.x + Math.cos(angle) * radius,
    y: enemy.y + Math.sin(angle) * radius,
  }))
}

// шаг симуляции: движение и атака зависят от dt, а не от частоты кадров
export const advanceBattle = (entities, dt, map, gatheringIds, relations = []) => {
  const byId = new Map(entities.map((entity) => [entity.id, entity]))

  entities.filter(isUnit).forEach((unit) => {
    if (unit.hp <= 0) return

    // свободное перемещение без приказа атаковать
    if (unit.attackTargetId === null) {
      if (gatheringIds?.has(unit.id)) return // маршрут добычи зависит от запаса и груза
      if (map) unit.remainingTime = advanceUnit(map, entities, unit, dt)
      else if (unit.target) Object.assign(unit, stepToTarget(unit, dt))
      return
    }

    const enemy = byId.get(unit.attackTargetId)
    const stats = typeOf(unit)
    const contactDistance = ATTACK_RANGE + stats.size / 2
    // цель погибла, стала союзником или до нее не дотянуться - приказ снимается, персонаж останавливается
    const unreachable = map && enemy && !canReach(map, unit, enemy, contactDistance)
    if (!canAttack(unit, enemy, relations) || unreachable) {
      unit.attackTargetId = null
      unit.attackCooldown = 0
      unit.target = null
      unit.path = []
      return
    }
    const distance = distanceToTarget(unit, enemy)

    if (distance > contactDistance) {
      // догоняем текущую позицию цели, в том числе движущейся
      const dx = enemy.x - unit.x
      const dy = enemy.y - unit.y
      const length = Math.hypot(dx, dy)
      const step = Math.min(stats.speed * dt, distance - contactDistance)

      if (map) {
        const moved = !unit.routeGoal || Math.hypot(unit.routeGoal.x - enemy.x, unit.routeGoal.y - enemy.y) > 0.5
        if ((moved || !unit.target) && !unit.repathDelay) {
          // для атаки достаточно любой свободной точки в радиусе удара
          routeUnit(map, entities.filter(isObstacle), unit, enemy, [],
            (point) => distanceToTarget(point, enemy) <= contactDistance + 1e-6)
          // у каждого своя добавка к паузе, чтобы бойцы не считали путь все в один кадр
          unit.repathDelay = 0.5 + (unit.id % 7) * 0.03
        }
        advanceUnit(map, entities, unit, Math.min(dt, (distance - contactDistance) / stats.speed))
      } else if (length > 0 && step > 0) {
        unit.x += (dx / length) * step
        unit.y += (dy / length) * step
      }

      // Если достигли дистанции удара в этом же кадре, сразу атакуем.
      if (distanceToTarget(unit, enemy) > contactDistance + 1e-6) {
        unit.attackCooldown = 0
        return
      }
    }

    unit.target = null
    unit.path = []
    // наносим фиксированный урон не чаще, чем attackSpeed ударов в секунду
    unit.attackCooldown -= dt
    if (unit.attackCooldown <= 0) {
      enemy.hp = Math.max(0, enemy.hp - stats.attack)
      unit.attackCooldown += 1 / stats.attackSpeed
      if (enemy.hp === 0) {
        unit.attackTargetId = null
        unit.attackCooldown = 0
      }
    }
  })

  // удаляем уничтоженные объекты и выработанные ресурсы, отменяем приказы на исчезнувшие цели
  const alive = entities.filter((entity) => {
    if (isResource(entity)) return entity.amount > 0
    return entity.hp > 0
  })
  const aliveIds = new Set(alive.map((entity) => entity.id))
  alive.filter(isUnit).forEach((unit) => {
    if (unit.attackTargetId !== null && !aliveIds.has(unit.attackTargetId)) {
      unit.attackTargetId = null
      unit.attackCooldown = 0
    }
  })

  return alive
}
